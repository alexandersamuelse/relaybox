const db = require('./db');

const PLANS = {
  starter: {
    id: 'starter', name: 'Starter', price: 19,
    automations: 3, runs: 500,
    blurb: 'For small teams getting their first replies on autopilot.',
    features: ['3 active automations', '500 automated emails / month', 'Inbox auto-replies', 'Form auto-responders', 'Email support'],
  },
  growth: {
    id: 'growth', name: 'Growth', price: 49,
    automations: 15, runs: 5000,
    blurb: 'For growing businesses handling steady customer email.',
    features: ['15 active automations', '5,000 automated emails / month', 'Everything in Starter', 'Scheduled emails & reminders', 'Business-hours rules'],
    popular: true,
  },
  scale: {
    id: 'scale', name: 'Scale', price: 149,
    automations: Infinity, runs: 50000,
    blurb: 'For high-volume teams and agencies.',
    features: ['Unlimited automations', '50,000 automated emails / month', 'Everything in Growth', 'Priority support', 'Onboarding call'],
  },
};

const TRIAL_DAYS = 14;

function stripePriceFor(planId) {
  return process.env[`STRIPE_PRICE_${planId.toUpperCase()}`] || null;
}

/** Whether the account may run automations right now, and why not if not. */
function entitlement(user) {
  const plan = PLANS[user.plan] || PLANS.starter;
  const now = Date.now();
  if (user.sub_status === 'active') return { ok: true, plan };
  if (user.sub_status === 'trialing') {
    if (!user.trial_ends_at || user.trial_ends_at > now) return { ok: true, plan, trial: true };
    return { ok: false, plan, reason: 'Your free trial has ended. Choose a plan to keep your automations running.' };
  }
  if (user.sub_status === 'past_due') return { ok: false, plan, reason: 'Your last payment failed. Update your billing details to resume automations.' };
  return { ok: false, plan, reason: 'You have no active subscription. Choose a plan to run automations.' };
}

function monthStart() {
  const d = new Date();
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

function runsThisMonth(userId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM runs WHERE user_id = ? AND status IN ('sent','simulated') AND created_at >= ?`)
    .get(userId, monthStart()).n;
}

function activeAutomationCount(userId) {
  return db.prepare('SELECT COUNT(*) AS n FROM automations WHERE user_id = ? AND active = 1').get(userId).n;
}

/** Can this user send one more automated email right now? */
function canSend(user) {
  const ent = entitlement(user);
  if (!ent.ok) return { ok: false, reason: ent.reason };
  if (runsThisMonth(user.id) >= ent.plan.runs) return { ok: false, reason: `Monthly limit of ${ent.plan.runs} emails reached on the ${ent.plan.name} plan.` };
  return { ok: true };
}

module.exports = { PLANS, TRIAL_DAYS, stripePriceFor, entitlement, runsThisMonth, activeAutomationCount, canSend };
