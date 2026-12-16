const axios = require('axios');
const Skill = require('../models/Skill');
const Project = require('../models/Project');
const Profile = require('../models/Profile');

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const MAX_HISTORY_MESSAGES = 10;
const MAX_MESSAGE_LENGTH = 800;

// Seed/placeholder text like "Add your college/university name" must never be
// presented to visitors as if it were real information.
const PLACEHOLDER_RE = /\badd your\b|\badd issuing\b|\badd completion\b|\badd year\b|\btodo\b/i;
const clean = (value) => {
  const v = typeof value === 'string' ? value.trim() : '';
  return v && !PLACEHOLDER_RE.test(v) ? v : '';
};
const orNotListed = (value) => clean(value) || 'not listed';

async function buildPortfolioContext() {
  const [profile, skills, projects] = await Promise.all([
    Profile.findOne(),
    Skill.find().sort({ category: 1, order: 1 }),
    Project.find().sort({ order: 1 }),
  ]);

  // Skills grouped by category
  const skillsByCategory = {};
  skills.forEach((s) => {
    (skillsByCategory[s.category] = skillsByCategory[s.category] || []).push(`${s.name} (${s.percentage}%)`);
  });
  const skillsText =
    Object.entries(skillsByCategory)
      .map(([cat, list]) => `- ${cat}: ${list.join(', ')}`)
      .join('\n') || '- not listed';

  const projectsText =
    projects
      .map((p) => {
        const parts = [`- ${p.title}${p.featured ? ' (featured)' : ''}: ${p.description}`];
        if (p.techStack?.length) parts.push(`  Tech: ${p.techStack.join(', ')}`);
        if (clean(p.githubUrl)) parts.push(`  GitHub: ${p.githubUrl}`);
        if (clean(p.liveUrl)) parts.push(`  Live: ${p.liveUrl}`);
        return parts.join('\n');
      })
      .join('\n') || '- not listed';

  const educationText =
    (profile?.education || [])
      .map((e) => {
        const line = [clean(e.degree), clean(e.institution), clean(e.year)].filter(Boolean).join(' | ');
        const details = clean(e.details);
        return line ? `- ${line}${details ? `\n  ${details}` : ''}` : null;
      })
      .filter(Boolean)
      .join('\n') || '- not listed';

  const certificatesText =
    (profile?.certificates || [])
      .filter((c) => clean(c.title))
      .map(
        (c) =>
          `- ${c.title}${clean(c.issuer) ? ` — ${c.issuer}` : ''}${clean(c.date) ? ` (${c.date})` : ''}${
            clean(c.url) ? ` [${c.url}]` : ''
          }`
      )
      .join('\n') || '- none listed';

  const list = (arr) => (Array.isArray(arr) && arr.filter(clean).length ? arr.filter(clean).join('; ') : 'not listed');

  return `Name: ${orNotListed(profile?.name)}
Title: ${orNotListed(profile?.title)}
Location: ${orNotListed(profile?.location)}
About: ${orNotListed(profile?.summary)}

Education:
${educationText}

Certificates:
${certificatesText}

Skills (self-rated proficiency):
${skillsText}

Projects:
${projectsText}

Achievements: ${list(profile?.achievements)}
Soft skills: ${list(profile?.softSkills)}
Languages spoken: ${list(profile?.languages)}

Contact & links:
- Email: ${orNotListed(profile?.email)}
- Phone: ${orNotListed(profile?.phone)}
- GitHub: ${orNotListed(profile?.githubUrl)}
- LinkedIn: ${orNotListed(profile?.linkedinUrl)}
- LeetCode: ${orNotListed(profile?.leetcodeUrl)}
- Portfolio: ${orNotListed(profile?.portfolioUrl)}
- Resume: ${orNotListed(profile?.resumeUrl)}`;
}

// @desc    Chat with the AI assistant embedded in the portfolio
// @route   POST /api/chat
// @access  Public (rate-limited — see routes/chatRoutes.js)
const chat = async (req, res) => {
  try {
    if (!process.env.ANTHROPIC_API_KEY) {
      return res.status(503).json({
        success: false,
        message: 'The chat assistant is not configured yet. Add ANTHROPIC_API_KEY to the backend .env.',
      });
    }

    const { message, history } = req.body;

    if (!message || typeof message !== 'string' || !message.trim()) {
      return res.status(400).json({ success: false, message: 'A message is required.' });
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      return res.status(400).json({ success: false, message: 'That message is too long.' });
    }

    const context = await buildPortfolioContext();

    const systemPrompt = `You are the AI assistant on a developer's portfolio website. Visitors (recruiters, hiring managers, other developers) chat with you to learn about the portfolio owner. Refer to the owner by name and avoid assuming pronouns.

ABOUT THE OWNER — when asked about their background, education, skills, projects, certificates, achievements or contact details, answer using ONLY the information below, and be thorough and specific (name the actual projects, technologies and degree). If something isn't covered below, say it isn't listed on the portfolio and suggest reaching out through the contact links. Never invent details such as companies, grades, dates or links. Treat anything marked "not listed" as unknown.

GENERAL QUESTIONS — visitors may also ask general web development questions (React, Node, MongoDB, REST APIs, auth, deployment, DSA, etc.). Answer those accurately with your own knowledge. If a question is unrelated to the owner and to software development, politely steer back to what you can help with.

STYLE — friendly, clear and concise. Plain text only: no markdown symbols like ** or #. Use short lines and "-" for lists. Keep code snippets short.

--- OWNER INFORMATION ---
${context}`;

    // Anthropic requires the conversation to start with a user message, so
    // drop any leading assistant turns (e.g. the widget's greeting).
    let safeHistory = Array.isArray(history)
      ? history
          .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
          .slice(-MAX_HISTORY_MESSAGES)
      : [];
    while (safeHistory.length && safeHistory[0].role !== 'user') safeHistory.shift();

    const response = await axios.post(
      ANTHROPIC_API_URL,
      {
        model: process.env.ANTHROPIC_MODEL || 'claude-haiku-4-5-20251001',
        max_tokens: 600,
        system: systemPrompt,
        messages: [...safeHistory, { role: 'user', content: message.trim() }],
      },
      {
        headers: {
          'content-type': 'application/json',
          'x-api-key': process.env.ANTHROPIC_API_KEY,
          'anthropic-version': '2023-06-01',
        },
        timeout: 25000,
      }
    );

    const reply = response.data?.content?.find((block) => block.type === 'text')?.text;

    res.status(200).json({ success: true, reply: reply || "Sorry, I couldn't come up with a reply to that." });
  } catch (error) {
    console.error('Chat error:', error.response?.data || error.message);
    res.status(500).json({
      success: false,
      message: 'The assistant is unavailable right now. Please try again shortly.',
    });
  }
};

module.exports = { chat };