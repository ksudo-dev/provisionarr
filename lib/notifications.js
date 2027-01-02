'use strict';

const crypto = require('node:crypto');
const requestNotifications = require('./request-notifications');
const { notificationStore } = require('./persistence');
function createNotifications({
  NOTIFICATION_STATE_FILE,
  requestHistory,
  loadUsers,
  diskStatus,
  adminAlerts,
  quotaStore,
  settings,
}) {
  const inbox = notificationStore(NOTIFICATION_STATE_FILE);
  async function sendEmail(recipients, subject, text) {
    if (!settings().notificationsEnabled) return { sent: false, reason: 'Email notifications are disabled.' };
    if (!settings().smtpHost || !settings().smtpFrom)
      return { sent: false, reason: 'Set the SMTP host and From address, then save settings.' };
    if (!recipients.length) return { sent: false, reason: 'No email recipient is configured.' };
    let nodemailer;
    try {
      nodemailer = require('nodemailer');
    } catch {
      return { sent: false, reason: 'Email transport is not installed.' };
    }
    const transport = nodemailer.createTransport({
      host: settings().smtpHost,
      port: Number(settings().smtpPort) || 587,
      secure: Boolean(settings().smtpSecure),
      requireTLS: !settings().smtpSecure && settings().smtpHost.toLowerCase() === 'smtp.gmail.com',
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 30000,
      auth: settings().smtpUser ? { user: settings().smtpUser, pass: settings().smtpPass } : undefined,
    });
    const result = await transport.sendMail({ from: settings().smtpFrom, to: recipients[0], subject, text });
    if (!result.accepted?.length)
      return { sent: false, reason: 'The mail server did not accept the recipient.' };
    return { sent: true };
  }
  function notificationFor(userId, type, title, message, href) {
    return {
      id: crypto.randomUUID(),
      userId,
      type,
      title,
      message,
      href,
      createdAt: new Date().toISOString(),
      read: false,
    };
  }
  function publicNotification(item) {
    return {
      id: item.id,
      type: item.type,
      title: item.title,
      message: item.message,
      href: item.href || '#/requests',
      createdAt: item.createdAt,
      read: Boolean(item.read),
    };
  }
  function notificationUnread(state, userId) {
    return state.notifications.filter((x) => x.userId === userId && !x.read).length;
  }
  function notificationInbox(userId, limit = 100, state = loadNotificationState()) {
    return state.notifications
      .filter((x) => x.userId === userId)
      .slice(0, Math.max(1, Math.min(200, Number(limit) || 100)))
      .map(publicNotification);
  }
  function loadNotificationState() {
    const state = inbox.read();
    return {
      ...state,
      items: state.items || {},
      notifications: Array.isArray(state.notifications) ? state.notifications : [],
      emailQueue: Array.isArray(state.emailQueue) ? state.emailQueue : [],
    };
  }
  function saveNotificationState(state) {
    inbox.write({
      notificationScopeVersion: 1,
      items: state.items || {},
      completedRequests: state.completedRequests || {},
      failureEmailBatches: state.failureEmailBatches || {},
      diskLow: Boolean(state.diskLow),
      notifications: (state.notifications || []).slice(0, 500),
      emailQueue: state.emailQueue || [],
    });
  }
  function queueEmail(state, users, subject, text, options = {}) {
    for (const user of users)
      if (user.email && (options.required || user.preferences?.notifications !== false)) {
        const eventKey = options.eventKey ? `${options.eventKey}:${user.id}` : null;
        if (eventKey && state.emailQueue.some((job) => job.eventKey === eventKey)) continue;
        state.emailQueue.push({
          id: crypto.randomUUID(),
          userId: user.id,
          subject,
          text,
          ...(eventKey ? { eventKey } : {}),
          required: Boolean(options.required),
          allowanceRequestId: options.allowanceRequestId || null,
          allowanceAudience: options.allowanceAudience || null,
        });
      }
  }
  let notificationCheckRunning = false;
  let adminAlertCheckRunning = false;
  async function checkAdminAlerts() {
    if (!process.env.PROVISIONARR_ADMIN_WEBHOOK_FILE || adminAlertCheckRunning) return;
    adminAlertCheckRunning = true;
    try {
      let requests = null;
      try {
        requests = await requestHistory();
      } catch {}
      await adminAlerts({ requests, disk: await diskStatus() });
    } finally {
      adminAlertCheckRunning = false;
    }
  }
  async function checkNotifications(now = Date.now()) {
    if (notificationCheckRunning) return;
    notificationCheckRunning = true;
    try {
      const [requests, disk] = await Promise.all([requestHistory(), diskStatus()]);
      const users = loadUsers(),
        owners = users.filter((x) => x.role === 'owner'),
        state = loadNotificationState();
      state.completedRequests = state.completedRequests || {};
      const activeRequests = [];
      for (const item of requests) {
        if (item.notificationUnavailable) {
          activeRequests.push(item);
          continue;
        }
        const status = item.displayStatus || item.status,
          key = requestNotifications.requestKey(item),
          legacyKey = `${item.service}:${item.arrId || item.title}:${item.requestedBy || 'owner'}`;
        if (!state.notificationScopeVersion && state.items[legacyKey] === 'available')
          state.completedRequests[key] = true;
        if (state.completedRequests[key] || item.status === 'pending_approval') continue;
        activeRequests.push(item);
        if (
          !state.notificationScopeVersion &&
          state.items[key] === undefined &&
          state.items[legacyKey] !== undefined
        )
          state.items[key] = state.items[legacyKey];
        if (state.items[key] === status) continue;
        state.items[key] = status;
        if (!['available', 'failed'].includes(status)) continue;
        const user = users.find((x) => x.id === item.requestedBy),
          recipients = [...(user ? [user] : []), ...(status === 'failed' ? owners : [])].filter(
            (x, i, a) => a.findIndex((y) => y.id === x.id) === i,
          );
        const message =
          status === 'available'
            ? `${item.title} is now available in your media library.`
            : `${item.title} needs attention. Please contact your system administrator.`;
        for (const recipient of recipients)
          state.notifications.unshift(
            notificationFor(recipient.id, status, item.title, message, '#/requests'),
          );
        if (status === 'available') {
          state.completedRequests[key] = true;
          if (settings().notificationsEnabled && settings().notifyAvailable)
            queueEmail(state, user ? [user] : [], `${item.title} is ready`, message);
        }
      }
      const failures = requestNotifications.failureEmails(
        activeRequests,
        users,
        state.failureEmailBatches || {},
        now,
      );
      state.failureEmailBatches = failures.batches;
      if (settings().notificationsEnabled && settings().notifyFailed)
        for (const email of failures.emails) queueEmail(state, [email.recipient], email.subject, email.text);

      if (disk.low && !state.diskLow) {
        const message = disk.error || `The media disk has ${disk.freeGb} GB (${disk.freePercent}%) free.`;
        for (const owner of owners)
          state.notifications.unshift(
            notificationFor(
              owner.id,
              'storage',
              `${settings().appName}: storage is low`,
              message,
              '#/status',
            ),
          );
        if (settings().notificationsEnabled && settings().notifyDiskLow)
          queueEmail(state, owners, `${settings().appName}: storage is low`, message);
      }
      state.diskLow = Boolean(disk.low);
      saveNotificationState(state);
      for (const job of state.emailQueue) {
        const user = loadUsers().find((x) => x.id === job.userId);
        if (!user || !user.email || (!job.required && user.preferences?.notifications === false)) {
          const current = loadNotificationState();
          current.emailQueue = current.emailQueue.filter((x) => x.id !== job.id);
          saveNotificationState(current);
          continue;
        }
        try {
          const result = await sendEmail([user.email], job.subject, job.text);
          if (!result.sent) {
            if (job.allowanceRequestId && job.allowanceAudience)
              quotaStore.markDelivery(job.allowanceRequestId, job.allowanceAudience, 'failed');
            console.error(`Email notification pending: ${result.reason}`);
            break;
          }
          const current = loadNotificationState();
          current.emailQueue = current.emailQueue.filter((x) => x.id !== job.id);
          saveNotificationState(current);
          if (job.allowanceRequestId && job.allowanceAudience)
            quotaStore.markDelivery(job.allowanceRequestId, job.allowanceAudience, 'smtp_accepted');
        } catch (error) {
          if (job.allowanceRequestId && job.allowanceAudience)
            quotaStore.markDelivery(job.allowanceRequestId, job.allowanceAudience, 'ambiguous');
          console.error(`Email notification pending: ${error.code || 'SMTP_ERROR'}`);
        }
      }
    } catch (error) {
      console.error(`Notification check failed: ${error.message}`);
    } finally {
      notificationCheckRunning = false;
    }
  }

  return {
    sendEmail,
    notificationFor,
    notificationInbox,
    notificationUnread,
    loadNotificationState,
    saveNotificationState,
    queueEmail,
    checkAdminAlerts,
    checkNotifications,
  };
}

module.exports = { createNotifications };
