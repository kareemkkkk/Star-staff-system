const { Client, GatewayIntentBits, EmbedBuilder, PermissionFlagsBits } = require('discord.js');
const fs = require('fs');
const path = require('path');
const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMessages, GatewayIntentBits.MessageContent, GatewayIntentBits.GuildMembers] });
const DATA_FILE = path.join(__dirname, 'points.json');
const load = () => fs.existsSync(DATA_FILE) ? JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')) : {};
const save = (d) => fs.writeFileSync(DATA_FILE, JSON.stringify(d, null, 2));const PREFIX = '!';
client.once('ready', () => console.log(`Ready: ${client.user.tag}`));
client.on('messageCreate', async (msg) => {
  if (msg.author.bot || !msg.guild || !msg.content.startsWith(PREFIX)) return;
  const args = msg.content.slice(1).trim().split(/\s+/);
  const cmd = args.shift().toLowerCase();
  const data = load();
  const g = data[msg.guild.id] ||= {};
  if (cmd === 'points') { const u = msg.mentions.users.first() || msg.author; return msg.reply(`نقاط **${u.username}**: **${g[u.id] || 0}**`); }  if (cmd === 'addpoint' || cmd === 'removepoint') {
    if (!msg.member.permissions.has(PermissionFlagsBits.ManageGuild)) return msg.reply('ما عندكش صلاحية.');
    const u = msg.mentions.users.first();
    const amt = parseInt(args[1], 10);
    if (!u || isNaN(amt)) return msg.reply(`الاستخدام: !${cmd} @member 5`);
    g[u.id] = cmd === 'addpoint' ? (g[u.id] || 0) + amt : Math.max(0, (g[u.id] || 0) - amt);
    save(data);
    return msg.reply(`تم التحديث لـ **${u.username}** (المجموع: **${g[u.id]}**).`);
  }
  if (cmd === 'top' || cmd === 'leaderboard') {
    const list = Object.entries(g).sort((a, b) => b[1] - a[1]).slice(0, 10);
    if (!list.length) return msg.reply('لا توجد نقاط بعد.');
    const lines = await Promise.all(list.map(async ([id, p], i) => `${i + 1}. **${(await client.users.fetch(id).catch(() => null))?.username || id}** — ${p}`));
    return msg.reply({ embeds: [new EmbedBuilder().setTitle('ترتيب النقاط').setDescription(lines.join('\n')).setColor(0x5865F2)] });
  }
});
client.login(process.env.DISCORD_TOKEN || 'PUT_YOUR_TOKEN_HERE');
