// The automation types a business can create, their starter templates, and form validation.
const { isValidTimezone } = require('./engine/time');

const TYPES = {
  auto_reply: {
    id: 'auto_reply',
    name: 'Inbox auto-reply',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="3"/><path d="M4 7l8 6 8-6"/></svg>',
    short: 'Answer incoming emails instantly — always, after hours, or when keywords match.',
    needsMailbox: true,
  },
  form_responder: {
    id: 'form_responder',
    name: 'Form auto-responder',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="3" width="14" height="18" rx="3"/><path d="M9 8h6M9 12h6M9 16h3"/></svg>',
    short: 'Reply to every contact or quote form submission and notify your team.',
  },
  scheduled_email: {
    id: 'scheduled_email',
    name: 'Scheduled email',
    icon: '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l3 2M9 3h6"/></svg>',
    short: 'Send recurring reminders, check-ins and reports on a schedule.',
  },
};

const TEMPLATES = [
  {
    key: 'ack', type: 'auto_reply', name: 'Support acknowledgement',
    blurb: 'Lets every customer know you got their email and when to expect an answer.',
    config: {
      match: 'all', when: 'always', cooldown_hours: 24,
      reply_subject: 'Re: {{subject}}',
      reply_body: 'Hi {{first_name}},\n\nThanks for contacting {{company}}! We have received your message and a member of our team will get back to you within one business day.\n\nBest regards,\nThe {{company}} team',
    },
  },
  {
    key: 'after_hours', type: 'auto_reply', name: 'After-hours reply',
    blurb: 'Replies only outside your opening hours, so nobody waits overnight in silence.',
    config: {
      match: 'all', when: 'outside_hours', cooldown_hours: 12,
      hours: { start: '09:00', end: '17:00', days: [1, 2, 3, 4, 5] },
      reply_subject: 'Re: {{subject}}',
      reply_body: 'Hi {{first_name}},\n\nThanks for your email. Our office is currently closed — we are open Monday to Friday, 9:00–17:00. We will reply as soon as we are back.\n\nKind regards,\n{{company}}',
    },
  },
  {
    key: 'pricing', type: 'auto_reply', name: 'Pricing question reply',
    blurb: 'Answers emails that mention price or cost with a link to your prices.',
    config: {
      match: 'keywords', keywords: 'price, pricing, quote, cost, how much', match_in: 'both', when: 'always', cooldown_hours: 72,
      reply_subject: 'Re: {{subject}} — our pricing',
      reply_body: 'Hi {{first_name}},\n\nThanks for your interest in {{company}}! You can find our current prices at https://example.com/pricing.\n\nIf you would like a custom quote, simply reply with a few details about what you need and we will get back to you today.\n\nBest,\n{{company}}',
    },
  },
  {
    key: 'contact', type: 'form_responder', name: 'Contact form thank-you',
    blurb: "Thanks people the moment they send your website's contact form.",
    config: {
      email_field: 'email',
      reply_subject: 'Thanks for reaching out to {{company}}',
      reply_body: 'Hi {{first_name}},\n\nThank you for contacting us! We received your message:\n\n“{{message}}”\n\nWe usually reply within a few hours during business days.\n\nBest regards,\n{{company}}',
      notify_email: '', redirect_url: '',
    },
  },
  {
    key: 'quote', type: 'form_responder', name: 'Quote request confirmation',
    blurb: 'Confirms quote requests instantly and tells the customer what happens next.',
    config: {
      email_field: 'email',
      reply_subject: 'We received your quote request',
      reply_body: 'Hi {{first_name}},\n\nThanks for requesting a quote for {{service}}. Our team is reviewing the details and will send you a personalised quote within 24 hours.\n\n— {{company}}',
      notify_email: '', redirect_url: '',
    },
  },
  {
    key: 'weekly', type: 'scheduled_email', name: 'Weekly team reminder',
    blurb: 'A reminder to your team on the same day and time every week.',
    config: {
      frequency: 'weekly', weekday: 1, monthday: 1, time: '08:30', recipients: '',
      subject: 'Weekly reminder — {{date}}',
      body: 'Good morning team,\n\nA quick reminder to update the order tracker and reply to any open customer emails before Wednesday.\n\nHave a great week!\n{{company}}',
    },
  },
  {
    key: 'invoice', type: 'scheduled_email', name: 'Monthly invoice reminder',
    blurb: 'A friendly monthly nudge to clients that their invoice is due.',
    config: {
      frequency: 'monthly', weekday: 1, monthday: 1, time: '10:00', recipients: '',
      subject: 'Your monthly invoice from {{company}}',
      body: 'Hello,\n\nThis is a friendly reminder that your monthly invoice from {{company}} is now due. Please reach out if you have any questions.\n\nThank you for your business!\n{{company}}',
    },
  },
];

function defaultConfig(type) {
  return structuredClone(TEMPLATES.find((t) => t.type === type).config);
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const str = (v, max = 5000) => String(v ?? '').trim().slice(0, max);

/** Turn a submitted form into a config object. Returns { cfg, errors }. */
function parseConfig(type, b) {
  const errors = [];
  let cfg;
  if (type === 'auto_reply') {
    const days = [].concat(b.days || []).map(Number).filter((d) => d >= 0 && d <= 6);
    cfg = {
      match: b.match === 'keywords' ? 'keywords' : 'all',
      keywords: str(b.keywords, 1000),
      match_in: ['subject', 'body', 'both'].includes(b.match_in) ? b.match_in : 'both',
      when: b.when === 'outside_hours' ? 'outside_hours' : 'always',
      hours: { start: str(b.hours_start) || '09:00', end: str(b.hours_end) || '17:00', days: days.length ? days : [1, 2, 3, 4, 5] },
      cooldown_hours: Math.min(720, Math.max(0, parseInt(b.cooldown_hours, 10) || 0)),
      reply_subject: str(b.reply_subject, 300),
      reply_body: str(b.reply_body),
    };
    if (cfg.match === 'keywords' && !cfg.keywords) errors.push('Add at least one keyword, or choose “every new email”.');
    if (cfg.when === 'outside_hours' && (!TIME_RE.test(cfg.hours.start) || !TIME_RE.test(cfg.hours.end) || cfg.hours.start >= cfg.hours.end)) {
      errors.push('Business hours need a valid start and end time (start before end).');
    }
    if (!cfg.reply_body) errors.push('The reply message cannot be empty.');
  } else if (type === 'form_responder') {
    cfg = {
      email_field: str(b.email_field, 64) || 'email',
      reply_subject: str(b.reply_subject, 300),
      reply_body: str(b.reply_body),
      notify_email: str(b.notify_email, 200),
      redirect_url: str(b.redirect_url, 500),
    };
    if (!cfg.reply_subject) errors.push('The reply subject cannot be empty.');
    if (!cfg.reply_body) errors.push('The reply message cannot be empty.');
    if (cfg.notify_email && !EMAIL_RE.test(cfg.notify_email)) errors.push('The team notification address is not a valid email.');
    if (cfg.redirect_url && !/^https?:\/\//i.test(cfg.redirect_url)) errors.push('The redirect URL must start with http:// or https://');
  } else if (type === 'scheduled_email') {
    cfg = {
      frequency: ['daily', 'weekdays', 'weekly', 'monthly'].includes(b.frequency) ? b.frequency : 'weekly',
      weekday: Math.min(6, Math.max(0, parseInt(b.weekday, 10) || 0)),
      monthday: Math.min(31, Math.max(1, parseInt(b.monthday, 10) || 1)),
      time: str(b.time) || '09:00',
      recipients: str(b.recipients, 5000),
      subject: str(b.subject, 300),
      body: str(b.body),
    };
    const list = cfg.recipients.split(/[,\n;]/).map((s) => s.trim()).filter(Boolean);
    if (!list.length) errors.push('Add at least one recipient.');
    if (list.length > 50) errors.push('A scheduled email can have at most 50 recipients.');
    const bad = list.filter((e) => !EMAIL_RE.test(e));
    if (bad.length) errors.push(`Not valid email addresses: ${bad.join(', ')}`);
    if (!TIME_RE.test(cfg.time)) errors.push('Choose a valid send time.');
    if (!cfg.subject) errors.push('The subject cannot be empty.');
    if (!cfg.body) errors.push('The message cannot be empty.');
  } else {
    errors.push('Unknown automation type.');
  }
  return { cfg, errors };
}

module.exports = { TYPES, TEMPLATES, defaultConfig, parseConfig, isValidTimezone };
