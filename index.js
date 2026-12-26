const {
  Client,
  GatewayIntentBits,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  PermissionFlagsBits
} = require('discord.js');
const fs = require('fs');
const path = require('path');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers
  ]
});

const PREFIX = '.';
const SERVER_NAME = 'STAFF POINTS';
const FOOTER_AUTHOR = 'By Legend';
const WARN_CHANNEL_NAME = 'warn';
const NEWS_CHANNEL_NAMES = ['news', 'النيوز'];
const MANAGER_ROLE_NAME = 'manager';

const DB_PATH = path.join(__dirname, 'database.json');

const REQUEST_POINTS = {
  ticket: { label: 'تيكت', points: 3 },
  mute: { label: 'ميوت', points: 5 },
  ban: { label: 'بان', points: 7 }
};

function loadDB() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(
      DB_PATH,
      JSON.stringify({ warns: {}, points: {}, pointLogs: {} }, null, 2)
    );
  }
  const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  data.warns = data.warns || {};
  data.points = data.points || {};
  data.pointLogs = data.pointLogs || {};
  return data;
}

function saveDB(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function recordPointOperation(db, guildId, userId, entryText) {
  db.pointLogs[guildId] = db.pointLogs[guildId] || {};
  db.pointLogs[guildId][userId] = db.pointLogs[guildId][userId] || {
    totalOperations: 0,
    items: []
  };

  const userLog = db.pointLogs[guildId][userId];
  userLog.totalOperations += 1;
  userLog.items.unshift({
    text: entryText,
    createdAt: Date.now()
  });
  userLog.items = userLog.items.slice(0, 20);
}

function parseDuration(str) {
  if (!str) return null;
  const match = str.trim().match(/^(\d+)(s|m|h|d)$/i);
  if (!match) return null;
  const value = parseInt(match[1], 10);
  const unit = match[2].toLowerCase();
  const multipliers = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
  };
  return value * multipliers[unit];
}

function isManagerOrAbove(member) {
  if (!member) return false;
  if (member.permissions.has(PermissionFlagsBits.Administrator)) return true;

  const managerRole = member.guild.roles.cache.find(
    r => r.name.toLowerCase() === MANAGER_ROLE_NAME.toLowerCase()
  );
  if (!managerRole) return false;

  return member.roles.highest.position >= managerRole.position;
}

function findNewsChannel(guild) {
  return guild.channels.cache.find(
    ch => ch.isTextBased() && NEWS_CHANNEL_NAMES.includes(ch.name.toLowerCase())
  );
}

function findWarnChannel(guild) {
  return guild.channels.cache.find(
    ch => ch.isTextBased() && ch.name.toLowerCase() === WARN_CHANNEL_NAME.toLowerCase()
  );
}

function buildStaffPointsEmbed({ guild, targetMember, points, totalOperations, items, activeWarns }) {
  const formattedLogs = items.length
    ? items
        .slice(0, 6)
        .map((item, idx) => `**${idx + 1}.** ${item.text}`)
        .join('\n\n')
    : 'لا توجد عمليات مسجلة بعد.';

  return new EmbedBuilder()
    .setColor('#22D3EE')
    .setTitle(`🏆 ${guild.name} | ${SERVER_NAME}`)
    .setThumbnail(targetMember.user.displayAvatarURL({ extension: 'png', size: 256 }))
    .setDescription(
      [
        `**العضو:** ${targetMember}`,
        '**الرصيد الحالي**',
        `**${points} Points**`,
        '',
        '**آخر العمليات**',
        formattedLogs
      ].join('\n')
    )
    .addFields(
      { name: '📊 ملخص النقاط', value: `**${points} نقطة**`, inline: false },
      { name: '🧾 العمليات المسجلة', value: `**${totalOperations}**`, inline: false },
      { name: '⚠️ الوارنات الحالية', value: `**${activeWarns}**`, inline: false }
    )
    .setFooter({ text: `${guild.name} • ${FOOTER_AUTHOR}` })
    .setTimestamp();
}

async function cleanupExpiredWarns() {
  const db = loadDB();
  const now = Date.now();
  let changed = false;

  for (const guildId of Object.keys(db.warns)) {
    const guildWarns = db.warns[guildId] || {};
    for (const userId of Object.keys(guildWarns)) {
      const before = guildWarns[userId].length;
      guildWarns[userId] = guildWarns[userId].filter(w => !w.expiresAt || w.expiresAt > now);
      if (guildWarns[userId].length !== before) changed = true;
      if (guildWarns[userId].length === 0) delete guildWarns[userId];
    }
    db.warns[guildId] = guildWarns;
  }

  if (changed) saveDB(db);
}

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);
  cleanupExpiredWarns();
  setInterval(cleanupExpiredWarns, 30 * 1000);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;
  if (!message.content.startsWith(PREFIX)) return;

  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const command = (args.shift() || '').toLowerCase();

  // 1) .warn @user <duration: 10m/2h/1d/perm> <reason>
  if (command === 'warn') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers) && !isManagerOrAbove(message.member)) {
      return message.reply('معندكش صلاحية إعطاء تحذير.');
    }

    const target = message.mentions.members.first() || await message.guild.members.fetch(args[0]).catch(() => null);
    if (!target) {
      return message.reply('اكتب الأمر صح: `.warn @الشخص 1d السبب` (أو `perm`).');
    }
    args.shift();

    const durationInput = args[0];
    let durationMs = null;
    let durationLabel = 'دائم';

    if (durationInput && durationInput.toLowerCase() !== 'perm') {
      const parsed = parseDuration(durationInput);
      if (!parsed) {
        return message.reply('حدد المدة صح مثل: `10m`، `2h`، `3d`، أو `perm`.');
      }
      durationMs = parsed;
      durationLabel = durationInput;
      args.shift();
    } else if (durationInput && durationInput.toLowerCase() === 'perm') {
      args.shift();
    }

    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';
    const expiresAt = durationMs ? Date.now() + durationMs : null;

    const db = loadDB();
    db.warns[message.guild.id] = db.warns[message.guild.id] || {};
    db.warns[message.guild.id][target.id] = db.warns[message.guild.id][target.id] || [];

    db.warns[message.guild.id][target.id].push({
      id: `${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      moderatorId: message.author.id,
      reason,
      createdAt: Date.now(),
      expiresAt
    });
    saveDB(db);

    const warnEmbed = new EmbedBuilder()
      .setColor('#FFA500')
      .setTitle(`warn ${target.user.username}`)
      .setDescription(
        `**تمتم**\n` +
        `**السبب:** ${reason}\n` +
        `**بواسطة:** ${message.author}\n` +
        `**المدة:** ${durationLabel}` +
        (expiresAt ? `\n**ينتهي:** <t:${Math.floor(expiresAt / 1000)}:R>` : '')
      )
      .setTimestamp();

    const warnChannel = findWarnChannel(message.guild);
    if (warnChannel) {
      await warnChannel.send({ embeds: [warnEmbed] });
      await message.react('✅').catch(() => {});
    } else {
      await message.reply({ embeds: [warnEmbed] });
    }
    return;
  }

  // 2) .unwarn @user [all | رقم] [السبب]
  if (command === 'unwarn') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers) && !isManagerOrAbove(message.member)) {
      return message.reply('معندكش صلاحية إزالة تحذير.');
    }

    const target = message.mentions.members.first() || await message.guild.members.fetch(args[0]).catch(() => null);
    if (!target) {
      return message.reply('اكتب الأمر صح: `.unwarn @الشخص` أو `.unwarn @الشخص all` أو `.unwarn @الشخص 1`.');
    }
    args.shift();

    const db = loadDB();
    const guildWarns = db.warns[message.guild.id] || {};
    const userWarns = guildWarns[target.id] || [];

    if (userWarns.length === 0) {
      return message.reply(`الشخص ${target} معندوش أي وارنات مسجلة.`);
    }

    let removedSummary = '';
    const selector = (args[0] || '').toLowerCase();

    if (selector === 'all') {
      args.shift();
      removedSummary = `تم مسح جميع الوارنات (${userWarns.length})`;
      delete guildWarns[target.id];
    } else if (/^\d+$/.test(selector)) {
      const index = parseInt(selector, 10) - 1;
      if (index < 0 || index >= userWarns.length) {
        return message.reply(`رقم الوارن غير صحيح. العدد الحالي: ${userWarns.length}.`);
      }
      args.shift();
      const [removed] = userWarns.splice(index, 1);
      removedSummary = `تم مسح الوارن رقم ${index + 1} (السبب السابق: ${removed.reason})`;
      if (userWarns.length === 0) delete guildWarns[target.id];
    } else {
      const removed = userWarns.pop();
      removedSummary = `تم مسح آخر وارن (السبب السابق: ${removed.reason})`;
      if (userWarns.length === 0) delete guildWarns[target.id];
    }

    db.warns[message.guild.id] = guildWarns;
    saveDB(db);

    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';
    const remaining = (db.warns[message.guild.id]?.[target.id]?.length) || 0;

    const unwarnEmbed = new EmbedBuilder()
      .setColor('#2ECC71')
      .setTitle(`unwarn ${target.user.username}`)
      .setDescription(
        `**تمتم**\n` +
        `**التفاصيل:** ${removedSummary}\n` +
        `**السبب:** ${reason}\n` +
        `**بواسطة:** ${message.author}\n` +
        `**الوارنات المتبقية:** ${remaining}`
      )
      .setTimestamp();

    const warnChannel = findWarnChannel(message.guild);
    if (warnChannel) {
      await warnChannel.send({ embeds: [unwarnEmbed] });
      await message.react('✅').catch(() => {});
    } else {
      await message.reply({ embeds: [unwarnEmbed] });
    }
    return;
  }

  // 3) .points [@user | ID]
  if (command === 'points') {
    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null) ||
      message.member;

    const db = loadDB();
    const userPoints = db.points[message.guild.id]?.[targetMember.id] || 0;
    const activeWarns = db.warns[message.guild.id]?.[targetMember.id]?.length || 0;
    const logData = db.pointLogs[message.guild.id]?.[targetMember.id] || {
      totalOperations: 0,
      items: []
    };

    const pointsEmbed = buildStaffPointsEmbed({
      guild: message.guild,
      targetMember,
      points: userPoints,
      totalOperations: logData.totalOperations,
      items: logData.items,
      activeWarns
    });

    await message.reply({ embeds: [pointsEmbed] });
    return;
  }

  // 4) .addponit @user | ID <amount> [السبب]
  if (command === 'addponit') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!targetMember) {
      return message.reply('اكتب الأمر صح: `.addponit @الشخص 5 السبب`');
    }
    args.shift();

    const amount = parseInt(args[0], 10);
    if (!args[0] || Number.isNaN(amount) || amount === 0) {
      return message.reply('حدد عدد النقاط صح (رقم غير صفر)، مثل: `.addponit @الشخص 5 السبب`');
    }
    args.shift();

    const reason = args.join(' ').trim() || 'إضافة يدوية';

    const db = loadDB();
    db.points[message.guild.id] = db.points[message.guild.id] || {};
    const oldPoints = db.points[message.guild.id][targetMember.id] || 0;
    const newPoints = oldPoints + amount;
    db.points[message.guild.id][targetMember.id] = newPoints;

    const sign = amount > 0 ? `+${amount}` : `${amount}`;
    recordPointOperation(
      db,
      message.guild.id,
      targetMember.id,
      `${sign} نقطة • ${reason} • \`${message.author.id}\``
    );
    saveDB(db);

    const addEmbed = new EmbedBuilder()
      .setColor(amount > 0 ? '#2ECC71' : '#E67E22')
      .setTitle(`add points ${targetMember.user.username}`)
      .setDescription(
        `**تمتم**\n` +
        `**العضو:** ${targetMember}\n` +
        `**التغيير:** ${sign} نقطة\n` +
        `**الرصيد السابق:** ${oldPoints}\n` +
        `**الرصيد الحالي:** ${newPoints}\n` +
        `**السبب:** ${reason}\n` +
        `**بواسطة:** ${message.author}`
      )
      .setTimestamp();

    await message.reply({ embeds: [addEmbed] });
    return;
  }

  // 5) .rest @user | ID [السبب]
  if (command === 'rest') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!targetMember) {
      return message.reply('اكتب الأمر صح: `.rest @الشخص [السبب]`');
    }
    args.shift();

    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';

    const db = loadDB();
    db.points[message.guild.id] = db.points[message.guild.id] || {};
    const oldPoints = db.points[message.guild.id][targetMember.id] || 0;
    db.points[message.guild.id][targetMember.id] = 0;

    recordPointOperation(
      db,
      message.guild.id,
      targetMember.id,
      `-${oldPoints} نقطة • تصفير الرصيد (${reason}) • \`${message.author.id}\``
    );
    saveDB(db);

    const resetEmbed = new EmbedBuilder()
      .setColor('#E67E22')
      .setTitle(`reset points ${targetMember.user.username}`)
      .setDescription(
        `**تمتم**\n` +
        `**العضو:** ${targetMember}\n` +
        `**النقاط السابقة:** ${oldPoints}\n` +
        `**النقاط الحالية:** 0\n` +
        `**السبب:** ${reason}\n` +
        `**بواسطة:** ${message.author}`
      )
      .setTimestamp();

    await message.reply({ embeds: [resetEmbed] });
    return;
  }

  // 6) طلبات النقاط: .ticket / .mute / .ban
  if (REQUEST_POINTS[command]) {
    const info = REQUEST_POINTS[command];
    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';

    const requestEmbed = new EmbedBuilder()
      .setColor('#3498DB')
      .setTitle(`طلب ${info.label}`)
      .setDescription(
        `**مقدم الطلب:** ${message.author}\n` +
        `**النوع:** ${info.label}\n` +
        `**النقاط المستحقة:** ${info.points}\n` +
        `**السبب:** ${reason}\n` +
        `**الحالة:** بانتظار موافقة رتبة \`${MANAGER_ROLE_NAME}\``
      )
      .setTimestamp();

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId(`req_approve_${command}_${message.author.id}`)
        .setLabel('موافقة')
        .setStyle(ButtonStyle.Success),
      new ButtonBuilder()
        .setCustomId(`req_reject_${command}_${message.author.id}`)
        .setLabel('رفض')
        .setStyle(ButtonStyle.Danger)
    );

    await message.reply({ embeds: [requestEmbed], components: [row] });
    return;
  }

  // 7) .upgrade @user @role [reason]
  if (command === 'upgrade') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const target = message.mentions.members.first();
    const roleMentions = [...message.mentions.roles.values()];
    const newRole = roleMentions[0];

    if (!target || !newRole) {
      return message.reply('اكتب الأمر صح: `.upgrade @الشخص @الرتبة_الجديدة [السبب]`');
    }

    const botMember = message.guild.members.me;
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) || newRole.position >= botMember.roles.highest.position) {
      return message.reply('تأكد إن البوت معاه صلاحية Manage Roles ورتبته أعلى من الرتبة الجديدة.');
    }

    const reason = args.filter(a => !a.startsWith('<@')).join(' ').trim() || 'ترقية مستحقة';

    await target.roles.add(newRole, `Upgraded by ${message.author.tag}: ${reason}`);

    const newsEmbed = new EmbedBuilder()
      .setColor('#2ECC71')
      .setTitle('🎉 ترقية جديدة')
      .setDescription(
        `**العضو:** ${target}\n` +
        `**الرتبة الجديدة:** ${newRole}\n` +
        `**تمت بواسطة:** ${message.author}\n` +
        `**السبب:** ${reason}`
      )
      .setTimestamp();

    const newsChannel = findNewsChannel(message.guild);
    if (newsChannel) {
      await newsChannel.send({ embeds: [newsEmbed] });
      await message.reply(`تمت ترقية ${target} إلى ${newRole} ونشر الخبر في ${newsChannel}.`);
    } else {
      await message.reply({ content: 'لم أجد روم النيوز (`news` أو `النيوز`)، تم إرسال الإعلان هنا:', embeds: [newsEmbed] });
    }
  }
});

client.on('interactionCreate', async (interaction) => {
  if (!interaction.isButton() || !interaction.guild) return;

  const parts = interaction.customId.split('_');
  if (parts[0] !== 'req') return;

  const action = parts[1];
  const command = parts[2];
  const requesterId = parts[3];

  const member = await interaction.guild.members.fetch(interaction.user.id).catch(() => null);
  if (!isManagerOrAbove(member)) {
    return interaction.reply({ content: `فقط رتبة \`${MANAGER_ROLE_NAME}\` وما فوقها تقدر تقبل أو ترفض الطلب.`, ephemeral: true });
  }

  const info = REQUEST_POINTS[command];
  if (!info) return;

  const originalEmbed = EmbedBuilder.from(interaction.message.embeds[0]);
  const reasonLine = originalEmbed.data.description?.match(/\*\*السبب:\*\*\s*(.+)/)?.[1] || info.label;

  if (action === 'approve') {
    const db = loadDB();
    db.points[interaction.guild.id] = db.points[interaction.guild.id] || {};
    db.points[interaction.guild.id][requesterId] =
      (db.points[interaction.guild.id][requesterId] || 0) + info.points;

    recordPointOperation(
      db,
      interaction.guild.id,
      requesterId,
      `+${info.points} نقطة • ${info.label} accepted • \`${reasonLine}\``
    );
    saveDB(db);

    originalEmbed
      .setColor('#2ECC71')
      .setFooter({ text: `تمت الموافقة بواسطة ${interaction.user.tag} • تمت إضافة ${info.points} نقاط` });

    await interaction.update({ embeds: [originalEmbed], components: [] });
  } else if (action === 'reject') {
    const db = loadDB();
    recordPointOperation(
      db,
      interaction.guild.id,
      requesterId,
      `0 نقطة • ${info.label} rejected • \`${reasonLine}\``
    );
    saveDB(db);

    originalEmbed
      .setColor('#E74C3C')
      .setFooter({ text: `تم الرفض بواسطة ${interaction.user.tag}` });

    await interaction.update({ embeds: [originalEmbed], components: [] });
  }
});

client.login(process.env.DISCORD_TOKEN);
