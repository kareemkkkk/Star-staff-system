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

const PREFIXES = ['~', '.'];
const WARN_CHANNEL_NAME = 'warn';
const NEWS_CHANNEL_NAMES = ['news', 'النيوز'];
const MANAGER_ROLE_NAME = 'manager';
const BOT_NAME = 'STAR';
const FOOTER_AUTHOR = 'By Kareem';

const DB_PATH = path.join(__dirname, 'database.json');

const REQUEST_POINTS = {
  ticket: { label: 'تيكت', points: 3, color: 0x38bdf8, emoji: '🎫' },
  mute: { label: 'ميوت', points: 5, color: 0xf59e0b, emoji: '🔇' },
  ban: { label: 'بان', points: 7, color: 0xef4444, emoji: '🔨' }
};

function loadDB() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(
      DB_PATH,
      JSON.stringify({ warns: {}, points: {}, history: {} }, null, 2)
    );
  }
  const data = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
  data.warns = data.warns || {};
  data.points = data.points || {};
  data.history = data.history || {};
  return data;
}

function saveDB(data) {
  fs.writeFileSync(DB_PATH, JSON.stringify(data, null, 2));
}

function addPointHistory(db, guildId, userId, delta, reason, actorId = null, targetId = null) {
  db.history[guildId] = db.history[guildId] || {};
  db.history[guildId][userId] = db.history[guildId][userId] || [];

  db.history[guildId][userId].unshift({
    id: `${Date.now()}-${Math.floor(Math.random() * 1000)}`,
    delta,
    reason,
    actorId,
    targetId,
    createdAt: Date.now()
  });

  if (db.history[guildId][userId].length > 50) {
    db.history[guildId][userId] = db.history[guildId][userId].slice(0, 50);
  }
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

function buildStarPointsEmbed(guild, member, points, totalLogs, activeWarns, history = []) {
  const formattedHistory = history.length
    ? history
        .slice(0, 8)
        .map((item, idx) => {
          const sign = item.delta >= 0 ? `+${item.delta}` : `${item.delta}`;
          const targetTxt = item.targetId ? ` • للعضو \`${item.targetId}\`` : '';
          const timeTxt = item.createdAt ? ` • <t:${Math.floor(item.createdAt / 1000)}:R>` : '';
          return `**${idx + 1}.** \`${sign} نقطة\` • ${item.reason}${targetTxt}${timeTxt}`;
        })
        .join('\n')
    : 'لا توجد عمليات مسجلة حتى الآن.';

  return new EmbedBuilder()
    .setColor(0x38bdf8)
    .setTitle(`🏆 ${BOT_NAME} | STAFF POINTS`)
    .setThumbnail(member.user.displayAvatarURL({ size: 256 }))
    .setDescription(
      [
        `**العضو:** ${member} (\`${member.id}\`)`,
        `**الرصيد الحالي:** \`${points} Points\``,
        `**الوارنات النشطة:** \`${activeWarns}\``,
        '',
        '**آخر العمليات**',
        formattedHistory,
        '',
        '📊 **ملخص النقاط**',
        `\`${points} نقطة\``,
        '🧾 **العمليات المسجلة**',
        `\`${totalLogs}\``
      ].join('\n')
    )
    .setFooter({ text: `${guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
    .setTimestamp();
}

function buildStarWarnEmbed(guild, target, moderator, reason, durationLabel, expiresAt, totalWarns, warnsList = []) {
  const listText = warnsList.length
    ? warnsList
        .slice(-5)
        .map((w, i) => {
          const exp = w.expiresAt ? `<t:${Math.floor(w.expiresAt / 1000)}:R>` : 'دائم';
          return `**${i + 1}.** ${w.reason} • (${exp})`;
        })
        .join('\n')
    : 'لا يوجد سجل إضافي.';

  return new EmbedBuilder()
    .setColor(0xffa500)
    .setTitle(`⚠️ ${BOT_NAME} | WARN LOG`)
    .setThumbnail(target.user.displayAvatarURL({ size: 256 }))
    .setDescription(
      [
        `**العضو:** ${target} (\`${target.id}\`)`,
        `**الحالة:** تم تسجيل التحذير بنجاح`,
        `**السبب:** ${reason}`,
        `**بواسطة:** ${moderator} (\`${moderator.id}\`)`,
        `**المدة:** \`${durationLabel}\``,
        expiresAt ? `**ينتهي:** <t:${Math.floor(expiresAt / 1000)}:R>` : '**ينتهي:** لا ينتهي (دائم)',
        '',
        '**سجل التحذيرات الأخيرة**',
        listText,
        '',
        '📌 **إجمالي التحذيرات الحالية**',
        `\`${totalWarns}\``
      ].join('\n')
    )
    .setFooter({ text: `${guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
    .setTimestamp();
}

function buildStarTicketRequestEmbed(guild, author, info, reason, currentPoints, totalLogs) {
  return new EmbedBuilder()
    .setColor(info.color)
    .setTitle(`${info.emoji} ${BOT_NAME} | ${info.label.toUpperCase()} REQUEST`)
    .setThumbnail(author.displayAvatarURL({ size: 256 }))
    .setDescription(
      [
        `**مقدم الطلب:** ${author} (\`${author.id}\`)`,
        `**نوع الطلب:** \`${info.label}\``,
        `**النقاط المستحقة:** \`+${info.points} Points\``,
        `**رصيد المقدم الحالي:** \`${currentPoints} Points\``,
        `**عدد عملياته المسجلة:** \`${totalLogs}\``,
        `**السبب:** ${reason}`,
        `**الحالة:** بانتظار موافقة رتبة \`${MANAGER_ROLE_NAME}\``,
        '',
        '📋 **تفاصيل المراجعة**',
        '• اضغط **موافقة** لإضافة النقاط وتسجيلها في السجل.',
        '• اضغط **رفض** لإغلاق الطلب بدون إضافة نقاط.'
      ].join('\n')
    )
    .setFooter({ text: `${guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
    .setTimestamp();
}

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);
  cleanupExpiredWarns();
  setInterval(cleanupExpiredWarns, 30 * 1000);
});

client.on('messageCreate', async (message) => {
  if (message.author.bot || !message.guild) return;

  const usedPrefix = PREFIXES.find(p => message.content.startsWith(p));
  if (!usedPrefix) return;

  const args = message.content.slice(usedPrefix.length).trim().split(/\s+/);
  const command = (args.shift() || '').toLowerCase();

  if (command === 'warn') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers) && !isManagerOrAbove(message.member)) {
      return message.reply('معندكش صلاحية إعطاء تحذير.');
    }

    const target =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!target) {
      return message.reply(`اكتب الأمر صح: \`${usedPrefix}warn @الشخص 1d السبب\` (أو \`perm\`).`);
    }
    args.shift();

    const durationInput = args[0];
    let durationMs = null;
    let durationLabel = 'perm';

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

    const userWarns = db.warns[message.guild.id][target.id];
    const warnEmbed = buildStarWarnEmbed(
      message.guild,
      target,
      message.author,
      reason,
      durationLabel,
      expiresAt,
      userWarns.length,
      userWarns
    );

    const warnChannel = findWarnChannel(message.guild);
    if (warnChannel) {
      await warnChannel.send({ embeds: [warnEmbed] });
      await message.react('✅').catch(() => {});
    } else {
      await message.reply({ embeds: [warnEmbed] });
    }
    return;
  }

  if (command === 'unwarn') {
    if (!message.member.permissions.has(PermissionFlagsBits.ModerateMembers) && !isManagerOrAbove(message.member)) {
      return message.reply('معندكش صلاحية إزالة تحذير.');
    }

    const target =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!target) {
      return message.reply(`اكتب الأمر صح: \`${usedPrefix}unwarn @الشخص\` أو \`${usedPrefix}unwarn @الشخص all\` أو \`${usedPrefix}unwarn @الشخص 1\`.`);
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
      removedSummary = `تم مسح الوارن رقم ${index + 1} (${removed.reason})`;
      if (userWarns.length === 0) delete guildWarns[target.id];
    } else {
      const removed = userWarns.pop();
      removedSummary = `تم مسح آخر وارن (${removed.reason})`;
      if (userWarns.length === 0) delete guildWarns[target.id];
    }

    db.warns[message.guild.id] = guildWarns;
    saveDB(db);

    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';
    const remaining = db.warns[message.guild.id]?.[target.id]?.length || 0;

    const unwarnEmbed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle(`✅ ${BOT_NAME} | UNWARN LOG`)
      .setThumbnail(target.user.displayAvatarURL({ size: 256 }))
      .setDescription(
        [
          `**العضو:** ${target} (\`${target.id}\`)`,
          `**التفاصيل:** ${removedSummary}`,
          `**السبب:** ${reason}`,
          `**بواسطة:** ${message.author} (\`${message.author.id}\`)`,
          '',
          '📌 **الوارنات المتبقية**',
          `\`${remaining}\``
        ].join('\n')
      )
      .setFooter({ text: `${message.guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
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

  if (command === 'points') {
    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null) ||
      message.member;

    const db = loadDB();
    const userPoints = db.points[message.guild.id]?.[targetMember.id] || 0;
    const activeWarns = db.warns[message.guild.id]?.[targetMember.id]?.length || 0;
    const history = db.history[message.guild.id]?.[targetMember.id] || [];

    const pointsEmbed = buildStarPointsEmbed(
      message.guild,
      targetMember,
      userPoints,
      history.length,
      activeWarns,
      history
    );

    await message.reply({ embeds: [pointsEmbed] });
    return;
  }

  if (command === 'addpoint' || command === 'addpoints') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!targetMember) {
      return message.reply(`اكتب الأمر صح: \`${usedPrefix}addpoint @الشخص 5 السبب\``);
    }
    args.shift();

    const delta = parseInt(args[0], 10);
    if (!Number.isInteger(delta) || delta === 0) {
      return message.reply(`حدد عدد نقاط صحيح (موجب أو سالب)، مثال: \`${usedPrefix}addpoint @الشخص 3 قبول تقديم\``);
    }
    args.shift();

    const reason = args.join(' ').trim() || 'إضافة نقاط يدوية';

    const db = loadDB();
    db.points[message.guild.id] = db.points[message.guild.id] || {};
    const oldPoints = db.points[message.guild.id][targetMember.id] || 0;
    const newPoints = oldPoints + delta;
    db.points[message.guild.id][targetMember.id] = newPoints;

    addPointHistory(db, message.guild.id, targetMember.id, delta, reason, message.author.id);
    saveDB(db);

    const history = db.history[message.guild.id][targetMember.id] || [];
    const activeWarns = db.warns[message.guild.id]?.[targetMember.id]?.length || 0;

    const addEmbed = buildStarPointsEmbed(
      message.guild,
      targetMember,
      newPoints,
      history.length,
      activeWarns,
      history
    );

    await message.reply({
      content: `تمت إضافة \`${delta >= 0 ? `+${delta}` : delta}\` نقطة إلى ${targetMember} بواسطة ${message.author} • السبب: ${reason}`,
      embeds: [addEmbed]
    });
    return;
  }

  if (command === 'rest') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const targetMember =
      message.mentions.members.first() ||
      (args[0] ? await message.guild.members.fetch(args[0]).catch(() => null) : null);

    if (!targetMember) {
      return message.reply(`اكتب الأمر صح: \`${usedPrefix}rest @الشخص [السبب]\``);
    }
    args.shift();

    const reason = args.join(' ').trim() || 'تصفير النقاط';

    const db = loadDB();
    db.points[message.guild.id] = db.points[message.guild.id] || {};
    const oldPoints = db.points[message.guild.id][targetMember.id] || 0;
    db.points[message.guild.id][targetMember.id] = 0;

    if (oldPoints !== 0) {
      addPointHistory(db, message.guild.id, targetMember.id, -oldPoints, `تصفير النقاط: ${reason}`, message.author.id);
    }
    saveDB(db);

    const resetEmbed = new EmbedBuilder()
      .setColor(0xe67e22)
      .setTitle(`🔄 ${BOT_NAME} | RESET POINTS`)
      .setThumbnail(targetMember.user.displayAvatarURL({ size: 256 }))
      .setDescription(
        [
          `**العضو:** ${targetMember} (\`${targetMember.id}\`)`,
          `**النقاط السابقة:** \`${oldPoints} Points\``,
          `**النقاط الحالية:** \`0 Points\``,
          `**السبب:** ${reason}`,
          `**بواسطة:** ${message.author} (\`${message.author.id}\`)`
        ].join('\n')
      )
      .setFooter({ text: `${message.guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
      .setTimestamp();

    await message.reply({ embeds: [resetEmbed] });
    return;
  }

  if (REQUEST_POINTS[command]) {
    const info = REQUEST_POINTS[command];
    const reason = args.join(' ').trim() || 'لم يتم تحديد سبب';

    const db = loadDB();
    const currentPoints = db.points[message.guild.id]?.[message.author.id] || 0;
    const totalLogs = db.history[message.guild.id]?.[message.author.id]?.length || 0;

    const requestEmbed = buildStarTicketRequestEmbed(
      message.guild,
      message.author,
      info,
      reason,
      currentPoints,
      totalLogs
    );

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

  if (command === 'upgrade') {
    if (!isManagerOrAbove(message.member)) {
      return message.reply(`الأمر ده متاح لرتبة \`${MANAGER_ROLE_NAME}\` وما فوقها فقط.`);
    }

    const target = message.mentions.members.first();
    const roleMentions = [...message.mentions.roles.values()];
    const newRole = roleMentions[0];

    if (!target || !newRole) {
      return message.reply(`اكتب الأمر صح: \`${usedPrefix}upgrade @الشخص @الرتبة_الجديدة [السبب]\``);
    }

    const botMember = message.guild.members.me;
    if (!botMember.permissions.has(PermissionFlagsBits.ManageRoles) || newRole.position >= botMember.roles.highest.position) {
      return message.reply('تأكد إن البوت معاه صلاحية Manage Roles ورتبته أعلى من الرتبة الجديدة.');
    }

    const reason = args.filter(a => !a.startsWith('<@')).join(' ').trim() || 'ترقية مستحقة';

    await target.roles.add(newRole, `Upgraded by ${message.author.tag}: ${reason}`);

    const newsEmbed = new EmbedBuilder()
      .setColor(0x2ecc71)
      .setTitle(`🎉 ${BOT_NAME} | UPGRADE`)
      .setThumbnail(target.user.displayAvatarURL({ size: 256 }))
      .setDescription(
        [
          `**العضو:** ${target} (\`${target.id}\`)`,
          `**الرتبة الجديدة:** ${newRole}`,
          `**تمت بواسطة:** ${message.author} (\`${message.author.id}\`)`,
          `**السبب:** ${reason}`
        ].join('\n')
      )
      .setFooter({ text: `${message.guild.name} • ${BOT_NAME} • ${FOOTER_AUTHOR}` })
      .setTimestamp();

    const newsChannel = findNewsChannel(message.guild);
    if (newsChannel) {
      await newsChannel.send({ embeds: [newsEmbed] });
      await message.reply(`تمت ترقية ${target} إلى ${newRole} ونشر الخبر في ${newsChannel}.`);
    } else {
      await message.reply({
        content: 'لم أجد روم النيوز (`news` أو `النيوز`)، تم إرسال الإعلان هنا:',
        embeds: [newsEmbed]
      });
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
    return interaction.reply({
      content: `فقط رتبة \`${MANAGER_ROLE_NAME}\` وما فوقها تقدر تقبل أو ترفض الطلب.`,
      ephemeral: true
    });
  }

  const info = REQUEST_POINTS[command];
  if (!info) return;

  const originalEmbed = EmbedBuilder.from(interaction.message.embeds[0]);

  if (action === 'approve') {
    const db = loadDB();
    db.points[interaction.guild.id] = db.points[interaction.guild.id] || {};
    const newPoints = (db.points[interaction.guild.id][requesterId] || 0) + info.points;
    db.points[interaction.guild.id][requesterId] = newPoints;

    addPointHistory(
      db,
      interaction.guild.id,
      requesterId,
      info.points,
      `طلب ${info.label} (موافقة)`,
      interaction.user.id
    );
    saveDB(db);

    originalEmbed
      .setColor(0x2ecc71)
      .setFooter({
        text: `${interaction.guild.name} • ${BOT_NAME} • تمت الموافقة بواسطة ${interaction.user.tag} (+${info.points})`
      });

    await interaction.update({ embeds: [originalEmbed], components: [] });
  } else if (action === 'reject') {
    const db = loadDB();
    addPointHistory(
      db,
      interaction.guild.id,
      requesterId,
      0,
      `طلب ${info.label} (مرفوض)`,
      interaction.user.id
    );
    saveDB(db);

    originalEmbed
      .setColor(0xef4444)
      .setFooter({
        text: `${interaction.guild.name} • ${BOT_NAME} • تم الرفض بواسطة ${interaction.user.tag}`
      });

    await interaction.update({ embeds: [originalEmbed], components: [] });
  }
});

client.login(process.env.DISCORD_TOKEN);
