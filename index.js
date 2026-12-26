// aegis_bot.js
// Node.js 18+
// deps: discord.js@14, better-sqlite3

const {
  Client,
  GatewayIntentBits,
  Partials,
  PermissionsBitField,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  ButtonStyle,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
  AuditLogEvent,
  ActivityType,
  ChannelType,
} = require("discord.js");
const Database = require("better-sqlite3");

// ============================================================
// CONFIG
// ============================================================

const TOKEN = process.env.DISCORD_TOKEN || "ضع_التوكن_هنا";
const PREFIX = ".";
const QUARANTINE_ROLE = "Aegis Quarantine";
const STAFF_NEWS_CHANNEL_NAME = "°⁺・ꜱᴛᴀꜰꜰ・ɴᴇᴡꜱ";
const APPLICATIONS_CHANNEL_ID = ""; // اختياري: ID روم مراجعة التقديمات

const OWNER_IDS = []; // ضع IDs الأونر هنا
const STAFF_ROLE_IDS = []; // اختياري: IDs رتب الإدارة المسموح لها بالأوامر
const WHITELISTED_BOT_IDS = []; // IDs بوتات مسموح دخولها

const SPAM_RATE = 5;
const SPAM_WINDOW = 3000; // ms
const RAID_JOIN_RATE = 5;
const RAID_WINDOW = 10000; // ms
const NUKE_THRESHOLD = 2; // صارم جداً في الـ OP
const NUKE_WINDOW = 10000; // ms

const LINK_RE = /(https?:\/\/|www\.)\S+/i;
const INVITE_RE = /(discord\.gg\/|discord\.com\/invite\/|discordapp\.com\/invite\/)/i;
const DANGEROUS_EXT = [".exe", ".bat", ".cmd", ".scr", ".vbs", ".ps1", ".jar", ".msi"];

const DANGEROUS_PERMS = [
  PermissionsBitField.Flags.Administrator,
  PermissionsBitField.Flags.ManageGuild,
  PermissionsBitField.Flags.ManageRoles,
  PermissionsBitField.Flags.ManageChannels,
  PermissionsBitField.Flags.BanMembers,
  PermissionsBitField.Flags.KickMembers,
  PermissionsBitField.Flags.ManageWebhooks,
  PermissionsBitField.Flags.MentionEveryone,
];

// ============================================================
// DB (SQLite)
// ============================================================

const db = new Database("aegis.db");
db.pragma("journal_mode = WAL");
db.exec(`
  CREATE TABLE IF NOT EXISTS config (
    guild_id TEXT, key TEXT, value TEXT,
    PRIMARY KEY (guild_id, key)
  );
  CREATE TABLE IF NOT EXISTS whitelist (
    guild_id TEXT, user_id TEXT,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS staff_points (
    guild_id TEXT, user_id TEXT, points INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (guild_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS staff_warns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT, user_id TEXT, reason TEXT, by_id TEXT, created_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS staff_upgrades (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    guild_id TEXT, user_id TEXT, role_id TEXT, reason TEXT, by_id TEXT, created_at INTEGER
  );
`);

// Caches
const alertChannels = new Map(); // guildId -> channelId
const whitelist = new Map(); // guildId -> Set(userId)
const spamTracker = new Map();
const joinTracker = new Map();
const nukeTracker = new Map();
const punishedRecently = new Set();

// Load configs
for (const row of db.prepare("SELECT * FROM config").all()) {
  if (row.key === "alert_channel") alertChannels.set(row.guild_id, row.value);
}
for (const row of db.prepare("SELECT * FROM whitelist").all()) {
  if (!whitelist.has(row.guild_id)) whitelist.set(row.guild_id, new Set());
  whitelist.get(row.guild_id).add(row.user_id);
}

// ============================================================
// CLIENT
// ============================================================

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildModeration,
    GatewayIntentBits.GuildWebhooks,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.GuildMember],
});

// ============================================================
// HELPERS
// ============================================================

function isWhitelisted(guild, userId) {
  if (!userId) return true;
  if (guild?.ownerId === userId) return true;
  if (OWNER_IDS.includes(userId)) return true;
  if (client.user && userId === client.user.id) return true;
  const set = whitelist.get(guild?.id);
  return set ? set.has(userId) : false;
}

function hasStaffPerm(member) {
  if (!member) return false;
  if (member.guild.ownerId === member.id) return true;
  if (OWNER_IDS.includes(member.id)) return true;
  if (member.permissions.has(PermissionsBitField.Flags.Administrator)) return true;
  return STAFF_ROLE_IDS.some((id) => member.roles.cache.has(id));
}

function findStaffNewsChannel(guild) {
  return (
    guild.channels.cache.find((c) => c.name === STAFF_NEWS_CHANNEL_NAME && c.isTextBased()) ||
    null
  );
}

function getPoints(guildId, userId) {
  const row = db
    .prepare("SELECT points FROM staff_points WHERE guild_id = ? AND user_id = ?")
    .get(guildId, userId);
  return row ? row.points : 0;
}

function addPoints(guildId, userId, delta) {
  const next = getPoints(guildId, userId) + delta;
  db.prepare(
    `INSERT INTO staff_points (guild_id, user_id, points) VALUES (?, ?, ?)
     ON CONFLICT(guild_id, user_id) DO UPDATE SET points = excluded.points`
  ).run(guildId, userId, next);
  return next;
}

async function sendAlert(guild, text) {
  const chId = alertChannels.get(guild.id);
  const ch =
    (chId && guild.channels.cache.get(chId)) || findStaffNewsChannel(guild);
  if (!ch || !ch.isTextBased()) return;
  try {
    await ch.send(`🚨 **AEGIS OP ALERT** — ${text}`);
  } catch {}
}

async function punish(member, reason, minutes = 60, { stripRoles = false, ban = false } = {}) {
  if (!member || member.user.bot) return;
  if (isWhitelisted(member.guild, member.id)) return;

  const key = `${member.guild.id}:${member.id}`;
  if (punishedRecently.has(key)) return;
  punishedRecently.add(key);
  setTimeout(() => punishedRecently.delete(key), 25_000);

  try {
    if (stripRoles) {
      const removable = member.roles.cache.filter(
        (r) => r.id !== member.guild.id && r.editable
      );
      if (removable.size) {
        await member.roles.remove(removable, `Aegis OP: ${reason}`).catch(() => {});
      }
    }

    const role = member.guild.roles.cache.find((r) => r.name === QUARANTINE_ROLE);
    if (role && !ban) {
      await member.roles.add(role, `Aegis: ${reason}`).catch(() => {});
    }

    if (ban && member.bannable) {
      await member.ban({ reason: `Aegis OP: ${reason}` }).catch(() => {});
    } else if (member.moderatable) {
      await member.timeout(minutes * 60_000, `Aegis: ${reason}`).catch(() => {});
    }

    console.log(`[PUNISH] ${member.user.tag} | ${reason} | ban=${ban}`);
  } catch (e) {
    console.log(`[PUNISH-FAIL] ${member?.user?.tag}: ${e.message}`);
  }
}

async function neutralizeExecutor(guild, executorId, reason) {
  if (isWhitelisted(guild, executorId)) return;
  const member = await guild.members.fetch(executorId).catch(() => null);
  if (member) {
    await punish(member, reason, 1440, { stripRoles: true, ban: true });
  } else {
    await guild.members.ban(executorId, { reason: `Aegis OP: ${reason}` }).catch(() => {});
  }
  await sendAlert(guild, `تم تحييد <@${executorId}> (\`${executorId}\`) — السبب: ${reason}`);
}

function buildUpgradeEmbed({ guild, targetUser, executorUser, newRole, reason, totalPoints }) {
  return new EmbedBuilder()
    .setColor(0x5865f2)
    .setAuthor({
      name: `${guild.name} • Star Staff System`,
      iconURL: guild.iconURL() || undefined,
    })
    .setTitle("🚀 إعلان ترقية إدارية جديدة")
    .setDescription(
      `يسر إدارة السيرفر تهنئة **${targetUser}** على ترقيته المستحقة تقديراً لجهوده ونشاطه.`
    )
    .setThumbnail(targetUser.displayAvatarURL({ size: 256 }))
    .addFields(
      { name: "👤 الموظف", value: `${targetUser} (\`${targetUser.id}\`)`, inline: true },
      { name: "🏅 الرتبة الجديدة", value: newRole ? `${newRole}` : "تم التحديث", inline: true },
      { name: "⭐ رصيد النقاط", value: `\`${totalPoints}\` نقطة`, inline: true },
      { name: "🛡️ بواسطة", value: `${executorUser}`, inline: true },
      { name: "📝 السبب", value: reason || "أداء مميز والتزام مستمر", inline: false }
    )
    .setFooter({ text: "Aegis OP • Star Staff System" })
    .setTimestamp();
}

// Periodic cleanup
setInterval(() => {
  const now = Date.now();
  for (const map of [spamTracker, joinTracker, nukeTracker]) {
    for (const [k, arr] of map) {
      const f = arr.filter((t) => now - t < 60_000);
      if (f.length) map.set(k, f);
      else map.delete(k);
    }
  }
}, 5000);

// ============================================================
// READY
// ============================================================

client.once("ready", async () => {
  console.log(`[+] Aegis OP online: ${client.user.tag} | guilds=${client.guilds.cache.size}`);
  client.user.setActivity("حماية السيرفر 🛡️", { type: ActivityType.Watching });

  const cmds = [
    {
      name: "aegis_setup",
      description: "تهيئة الحماية الكاملة",
      defaultMemberPermissions: PermissionsBitField.Flags.Administrator,
    },
    {
      name: "aegis_whitelist",
      description: "تجاهل الحماية لمستخدم",
      options: [{ name: "member", description: "العضو", type: 6, required: true }],
      defaultMemberPermissions: PermissionsBitField.Flags.Administrator,
    },
    {
      name: "aegis_remove",
      description: "إزالة من القائمة البيضاء",
      options: [{ name: "member", description: "العضو", type: 6, required: true }],
      defaultMemberPermissions: PermissionsBitField.Flags.Administrator,
    },
    {
      name: "aegis_status",
      description: "عرض حالة الحماية",
    },
  ];
  await client.application.commands.set(cmds);
  console.log("[*] Slash commands registered.");
});

// ============================================================
// AUTO-MOD: MESSAGES + STAFF PREFIX COMMANDS
// ============================================================

client.on("messageCreate", async (message) => {
  if (!message.guild || message.author.bot) return;

  const guildId = message.guild.id;
  const userId = message.author.id;
  const now = Date.now();

  // Auto-Mod (لغير المستثنين)
  if (!isWhitelisted(message.guild, userId)) {
    const key = `${guildId}|${userId}`;
    const arr = (spamTracker.get(key) || []).filter((t) => now - t < SPAM_WINDOW);
    arr.push(now);
    spamTracker.set(key, arr);
    if (arr.length >= SPAM_RATE) {
      try {
        const msgs = await message.channel.messages.fetch({ limit: 10 });
        const toDelete = msgs.filter((m) => m.author.id === userId);
        await message.channel.bulkDelete(toDelete, true).catch(() => {});
      } catch {}
      await punish(message.member, "Spam flood", 30);
      spamTracker.delete(key);
      return;
    }

    if (
      INVITE_RE.test(message.content) &&
      !message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)
    ) {
      await message.delete().catch(() => {});
      await message.channel
        .send(`⚠️ ${message.author} الدعوات ممنوعة.`)
        .then((m) => setTimeout(() => m.delete().catch(() => {}), 5000))
        .catch(() => {});
      return;
    }

    if (
      LINK_RE.test(message.content) &&
      !message.member.permissions.has(PermissionsBitField.Flags.ManageMessages)
    ) {
      await message.delete().catch(() => {});
      await message.channel
        .send(`⚠️ ${message.author} الروابط ممنوعة.`)
        .then((m) => setTimeout(() => m.delete().catch(() => {}), 5000))
        .catch(() => {});
      return;
    }

    if (message.attachments.size > 0) {
      for (const att of message.attachments.values()) {
        const lower = att.filename.toLowerCase();
        if (DANGEROUS_EXT.some((ext) => lower.endsWith(ext))) {
          await message.delete().catch(() => {});
          await punish(message.member, `ملف خطر: ${att.filename}`, 120);
          return;
        }
      }
    }
  }

  // Prefix Commands (Star Staff)
  if (!message.content.startsWith(PREFIX)) return;
  const args = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const cmd = (args.shift() || "").toLowerCase();

  if (cmd === "apply" || cmd === "staffpanel") {
    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder()
        .setCustomId("open_staff_apply_modal")
        .setLabel("تقديم على الإدارة")
        .setStyle(ButtonStyle.Primary)
        .setEmoji("📩")
    );
    const embed = new EmbedBuilder()
      .setColor(0x2b2d31)
      .setTitle("📋 نظام التقديم الإداري التفاعلي")
      .setDescription("اضغط على الزر بالأسفل لفتح نموذج التقديم وتعبئة بياناتك.");
    return message.reply({ embeds: [embed], components: [row] });
  }

  if (!hasStaffPerm(message.member)) return;

  const targetId = message.mentions.users.first()?.id || args[0]?.replace(/[<@!>]/g, "");

  if (cmd === "addpoint" || cmd === "addponit") {
    const delta = Number(args[1]);
    if (!targetId || Number.isNaN(delta)) {
      return message.reply("الاستخدام: `.addpoint @member <amount>`");
    }
    const next = addPoints(guildId, targetId, delta);
    return message.reply(`✅ تم تحديث نقاط <@${targetId}> ليصبح الرصيد: **${next}**`);
  }

  if (cmd === "points") {
    const id = targetId || userId;
    return message.reply(`⭐ رصيد نقاط <@${id}> هو: **${getPoints(guildId, id)}**`);
  }

  if (cmd === "warn") {
    if (!targetId) return message.reply("الاستخدام: `.warn @member [reason]`");
    const reason = args.slice(1).join(" ") || "مخالفة إدارية";
    db.prepare(
      "INSERT INTO staff_warns (guild_id, user_id, reason, by_id, created_at) VALUES (?, ?, ?, ?, ?)"
    ).run(guildId, targetId, reason, userId, now);
    const count = db
      .prepare("SELECT COUNT(*) AS c FROM staff_warns WHERE guild_id = ? AND user_id = ?")
      .get(guildId, targetId).c;
    return message.reply(`⚠️ تم تسجيل تحذير على <@${targetId}> (الإجمالي: **${count}**) — السبب: ${reason}`);
  }

  if (cmd === "unwarn") {
    if (!targetId) return message.reply("الاستخدام: `.unwarn @member`");
    const last = db
      .prepare("SELECT id FROM staff_warns WHERE guild_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1")
      .get(guildId, targetId);
    if (!last) return message.reply("لا توجد تحذيرات مسجلة على هذا العضو.");
    db.prepare("DELETE FROM staff_warns WHERE id = ?").run(last.id);
    return message.reply(`✅ تم إزالة آخر تحذير عن <@${targetId}>.`);
  }

  if (cmd === "upgrade") {
    const targetUser = message.mentions.users.first();
    const roleMention = message.mentions.roles.first();
    if (!targetUser) {
      return message.reply("الاستخدام: `.upgrade @member @role [reason]`");
    }

    const reason = args.slice(roleMention ? 2 : 1).join(" ") || "أداء مميز والتزام مستمر";
    const member = await message.guild.members.fetch(targetUser.id).catch(() => null);
    if (roleMention && member) {
      await member.roles.add(roleMention, `Upgrade by ${message.author.tag}`).catch(() => {});
    }

    const totalPoints = getPoints(guildId, targetUser.id);
    const embed = buildUpgradeEmbed({
      guild: message.guild,
      targetUser,
      executorUser: message.author,
      newRole: roleMention,
      reason,
      totalPoints,
    });

    const newsChannel = findStaffNewsChannel(message.guild);
    if (newsChannel) {
      await newsChannel.send({ content: `${targetUser}`, embeds: [embed] });
      await message.reply(`✅ تم إرسال إعلان الترقية في <#${newsChannel.id}>.`);
    } else {
      await message.reply({
        content: `⚠️ لم أجد روم \`${STAFF_NEWS_CHANNEL_NAME}\`، تم إرسال الإعلان هنا:`,
        embeds: [embed],
      });
    }

    db.prepare(
      "INSERT INTO staff_upgrades (guild_id, user_id, role_id, reason, by_id, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    ).run(guildId, targetUser.id, roleMention?.id || null, reason, userId, now);
  }
});

// ============================================================
// ANTI-BOT & ANTI-RAID
// ============================================================

client.on("guildMemberAdd", async (member) => {
  const guild = member.guild;

  // Anti-Bot
  if (
    member.user.bot &&
    !WHITELISTED_BOT_IDS.includes(member.id) &&
    !isWhitelisted(guild, member.id)
  ) {
    await member.ban({ reason: "Aegis OP: Unauthorized Bot" }).catch(() => {});
    const logs = await guild.fetchAuditLogs({ type: AuditLogEvent.BotAdd, limit: 3 }).catch(() => null);
    const entry = logs?.entries.find((e) => e.targetId === member.id && Date.now() - e.createdTimestamp < 10_000);
    if (entry?.executorId) {
      await neutralizeExecutor(guild, entry.executorId, `إدخال بوت غير مصرح به (${member.user.tag})`);
    }
    return;
  }

  if (isWhitelisted(guild, member.id)) return;

  const now = Date.now();
  const arr = (joinTracker.get(guild.id) || []).filter((t) => now - t < RAID_WINDOW);
  arr.push(now);
  joinTracker.set(guild.id, arr);

  if (arr.length >= RAID_JOIN_RATE) {
    await sendAlert(guild, `RAID DETECTED — ${arr.length} joins in ${RAID_WINDOW / 1000}s`);
    await punish(member, "Raid join spike", 1440);
  }
});

// ============================================================
// ANTI-NUKE + WEBHOOKS + PRIVILEGE ESCALATION
// ============================================================

const DESTRUCTIVE = new Set([
  AuditLogEvent.ChannelDelete,
  AuditLogEvent.RoleDelete,
  AuditLogEvent.MemberKick,
  AuditLogEvent.MemberBanAdd,
  AuditLogEvent.GuildUpdate,
]);

client.on("guildAuditLogEntryCreate", async (entry, guild) => {
  if (!entry.executorId || entry.executorId === client.user.id) return;
  if (!DESTRUCTIVE.has(entry.action)) return;
  if (isWhitelisted(guild, entry.executorId)) return;

  const key = `${guild.id}|${entry.executorId}`;
  const now = Date.now();
  const arr = (nukeTracker.get(key) || []).filter((t) => now - t < NUKE_WINDOW);
  arr.push(now);
  nukeTracker.set(key, arr);

  if (arr.length >= NUKE_THRESHOLD) {
    await neutralizeExecutor(guild, entry.executorId, `Anti-Nuke (${entry.action} x${arr.length})`);
  }
});

client.on("webhooksUpdate", async (channel) => {
  if (!channel.guild) return;
  const hooks = await channel.fetchWebhooks().catch(() => null);
  if (!hooks) return;
  for (const [, hook] of hooks) {
    const ownerId = hook.owner?.id;
    if (!ownerId || !isWhitelisted(channel.guild, ownerId)) {
      await hook.delete("Aegis OP: Untrusted Webhook").catch(() => {});
      if (ownerId) {
        await neutralizeExecutor(channel.guild, ownerId, "إنشاء Webhook غير مصرح به");
      }
    }
  }
});

client.on("guildMemberUpdate", async (oldMember, newMember) => {
  const gained = DANGEROUS_PERMS.some(
    (p) => !oldMember.permissions.has(p) && newMember.permissions.has(p)
  );
  if (!gained) return;

  const logs = await newMember.guild
    .fetchAuditLogs({ type: AuditLogEvent.MemberRoleUpdate, limit: 3 })
    .catch(() => null);
  const entry = logs?.entries.find(
    (e) => e.targetId === newMember.id && Date.now() - e.createdTimestamp < 10_000
  );
  if (entry?.executorId && !isWhitelisted(newMember.guild, entry.executorId)) {
    const added = newMember.roles.cache.filter(
      (r) => !oldMember.roles.cache.has(r.id) && r.editable
    );
    if (added.size) {
      await newMember.roles.remove(added, "Aegis OP: Privilege Escalation").catch(() => {});
    }
    await neutralizeExecutor(newMember.guild, entry.executorId, "منح صلاحيات خطيرة");
  }
});

// ============================================================
// INTERACTIONS (slash commands + apply modal)
// ============================================================

client.on("interactionCreate", async (interaction) => {
  if (interaction.isButton() && interaction.customId === "open_staff_apply_modal") {
    const modal = new ModalBuilder().setCustomId("staff_apply_modal").setTitle("نموذج التقديم الإداري");
    const ageInput = new TextInputBuilder()
      .setCustomId("age")
      .setLabel("عمرك وخبرتك الإدارية")
      .setStyle(TextInputStyle.Short)
      .setRequired(true);
    const whyInput = new TextInputBuilder()
      .setCustomId("why")
      .setLabel("لماذا يجب قبولك في الإدارة؟")
      .setStyle(TextInputStyle.Paragraph)
      .setRequired(true);
    modal.addComponents(
      new ActionRowBuilder().addComponents(ageInput),
      new ActionRowBuilder().addComponents(whyInput)
    );
    return interaction.showModal(modal);
  }

  if (interaction.isModalSubmit() && interaction.customId === "staff_apply_modal") {
    const age = interaction.fields.getTextInputValue("age");
    const why = interaction.fields.getTextInputValue("why");
    const embed = new EmbedBuilder()
      .setColor(0x57f287)
      .setTitle("📥 طلب تقديم إداري جديد")
      .setThumbnail(interaction.user.displayAvatarURL())
      .addFields(
        { name: "المتقدم", value: `${interaction.user} (\`${interaction.user.id}\`)` },
        { name: "العمر / الخبرة", value: age },
        { name: "السبب", value: why }
      )
      .setTimestamp();

    const reviewChannel =
      (APPLICATIONS_CHANNEL_ID && interaction.guild.channels.cache.get(APPLICATIONS_CHANNEL_ID)) ||
      findStaffNewsChannel(interaction.guild);
    if (reviewChannel?.isTextBased()) {
      await reviewChannel.send({ embeds: [embed] }).catch(() => {});
    }
    return interaction.reply({ content: "✅ تم إرسال طلبك بنجاح، سيتم مراجعته.", ephemeral: true });
  }

  if (!interaction.isChatInputCommand()) return;

  try {
    if (interaction.commandName === "aegis_setup") {
      await interaction.deferReply({ ephemeral: true });
      const guild = interaction.guild;

      let role = guild.roles.cache.find((r) => r.name === QUARANTINE_ROLE);
      if (!role) {
        role = await guild.roles
          .create({
            name: QUARANTINE_ROLE,
            color: 0x8b0000,
            permissions: [],
            reason: "Aegis Setup",
          })
          .catch(() => null);
        if (role) {
          for (const ch of guild.channels.cache.values()) {
            if (ch.isTextBased()) {
              await ch.permissionOverwrites
                .edit(role, { SendMessages: false, ViewChannel: true })
                .catch(() => {});
            }
          }
        }
      }

      let ch = guild.channels.cache.find((c) => c.name === "aegis-alerts");
      if (!ch) {
        ch = await guild.channels
          .create({
            name: "aegis-alerts",
            type: ChannelType.GuildText,
            permissionOverwrites: [
              { id: guild.id, deny: [PermissionsBitField.Flags.ViewChannel] },
            ],
          })
          .catch(() => null);
      }
      if (ch) {
        alertChannels.set(guild.id, ch.id);
        db.prepare("INSERT OR REPLACE INTO config (guild_id, key, value) VALUES (?, ?, ?)")
          .run(guild.id, "alert_channel", ch.id);
      }

      await interaction.editReply("✅ Aegis OP Shield جاهز مع نظام الإدارة.");
    } else if (interaction.commandName === "aegis_whitelist") {
      await interaction.deferReply({ ephemeral: true });
      const member = interaction.options.getMember("member");
      if (!member) return interaction.editReply("العضو غير موجود.");
      if (!whitelist.has(interaction.guildId)) whitelist.set(interaction.guildId, new Set());
      whitelist.get(interaction.guildId).add(member.id);
      db.prepare("INSERT OR IGNORE INTO whitelist (guild_id, user_id) VALUES (?, ?)")
        .run(interaction.guildId, member.id);
      await interaction.editReply(`✅ ${member} في القائمة البيضاء.`);
    } else if (interaction.commandName === "aegis_remove") {
      await interaction.deferReply({ ephemeral: true });
      const member = interaction.options.getMember("member");
      if (!member) return interaction.editReply("العضو غير موجود.");
      whitelist.get(interaction.guildId)?.delete(member.id);
      db.prepare("DELETE FROM whitelist WHERE guild_id=? AND user_id=?")
        .run(interaction.guildId, member.id);
      await interaction.editReply(`✅ أُزيل ${member} من القائمة البيضاء.`);
    } else if (interaction.commandName === "aegis_status") {
      const g = interaction.guild;
      const qRole = g.roles.cache.find((r) => r.name === QUARANTINE_ROLE);
      const alertId = alertChannels.get(g.id);
      const wlCount = whitelist.get(g.id)?.size ?? 0;

      const embed = new EmbedBuilder()
        .setTitle("Aegis OP Shield Status")
        .setColor(0x00aa55)
        .addFields(
          { name: "Quarantine Role", value: qRole ? "✅ موجودة" : "❌ غير موجودة", inline: true },
          { name: "Alert Channel", value: alertId ? `<#${alertId}>` : "❌ غير محدد", inline: true },
          { name: "Whitelist Count", value: String(wlCount), inline: true },
          { name: "Anti-Spam", value: `\`${SPAM_RATE}\` رسائل / \`${SPAM_WINDOW / 1000}s\``, inline: true },
          { name: "Anti-Raid", value: `\`${RAID_JOIN_RATE}\` دخول / \`${RAID_WINDOW / 1000}s\``, inline: true },
          { name: "Anti-Nuke", value: `\`${NUKE_THRESHOLD}\` إجراءات / \`${NUKE_WINDOW / 1000}s\``, inline: true }
        );

      await interaction.reply({ embeds: [embed] });
    }
  } catch (err) {
    console.error("[INTERACTION-ERR]", err);
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply("⚠️ خطأ داخلي.").catch(() => {});
    } else {
      await interaction.reply({ content: "⚠️ خطأ داخلي.", ephemeral: true }).catch(() => {});
    }
  }
});

// ============================================================
// LOGIN
// ============================================================

if (!TOKEN || TOKEN === "ضع_التوكن_هنا") {
  console.error("❌ ضع التوكن في DISCORD_TOKEN أو عدّل الملف.");
  process.exit(1);
}
client.login(TOKEN).catch((err) => {
  console.error("❌ فشل تسجيل الدخول:", err.message);
  process.exit(1);
});
