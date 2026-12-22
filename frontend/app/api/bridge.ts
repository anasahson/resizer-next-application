/* eslint-disable @typescript-eslint/no-require-imports */
import { lookup } from 'node:dns/promises';
import net from 'node:net';

export const runtime = 'nodejs';

type Controller = Record<string, any>;
type Route = {
  method: string;
  path: string;
  controller?: string;
  action?: string;
  auth?: 'optional' | 'required' | 'superadmin';
  upload?: { field: string; maxFiles: number };
  limiter?: 'auth' | 'contact' | 'url' | 'upload';
  inline?: (req: any, res: CompatResponse) => any;
};

const controllerCache: Record<string, Controller> = {};

function controller(name: string): Controller {
  if (!controllerCache[name]) {
    switch (name) {
      case 'admin':
        controllerCache[name] = require('../../server/controllers/admin.controller');
        break;
      case 'analytics':
        controllerCache[name] = require('../../server/controllers/analytics.controller');
        break;
      case 'auth':
        controllerCache[name] = require('../../server/controllers/auth.controller');
        break;
      case 'auth0':
        controllerCache[name] = require('../../server/controllers/auth0Admin.controller');
        break;
      case 'blog':
        controllerCache[name] = require('../../server/services/blog.service');
        break;
      case 'contact':
        controllerCache[name] = require('../../server/controllers/contact.controller');
        break;
      case 'dashboard':
        controllerCache[name] = require('../../server/controllers/dashboard.controller');
        break;
      case 'export':
        controllerCache[name] = require('../../server/controllers/export.controller');
        break;
      case 'image':
        controllerCache[name] = require('../../server/controllers/image.controller');
        break;
      case 'posthog':
        controllerCache[name] = require('../../server/controllers/posthogAdmin.controller');
        break;
      case 'referral':
        controllerCache[name] = require('../../server/controllers/referral.controller');
        break;
      case 'share':
        controllerCache[name] = require('../../server/controllers/share.controller');
        break;
      case 'storage':
        controllerCache[name] = require('../../server/controllers/storage.controller');
        break;
      case 'subscription':
        controllerCache[name] = require('../../server/controllers/subscription.controller');
        break;
      default:
        throw new Error(`Unknown API controller: ${name}`);
    }
  }
  return controllerCache[name];
}

class CompatResponse {
  statusCode = 200;
  headers = new Headers();
  body: BodyInit | null = null;
  finished = false;
  private listeners: Record<string, Array<() => void>> = {};

  status(code: number) {
    this.statusCode = code;
    return this;
  }

  setHeader(name: string, value: string | number) {
    this.headers.set(name, String(value));
    return this;
  }

  set(name: string | Record<string, string | number>, value?: string | number) {
    if (typeof name === 'string') {
      this.setHeader(name, value ?? '');
    } else {
      Object.entries(name).forEach(([key, headerValue]) => this.setHeader(key, headerValue));
    }
    return this;
  }

  json(value: unknown) {
    this.headers.set('Content-Type', 'application/json; charset=utf-8');
    this.body = JSON.stringify(value);
    if (typeof this.body === 'string') this.headers.set('Content-Length', String(Buffer.byteLength(this.body)));
    this.finish();
    return this;
  }

  send(value?: unknown) {
    if (value === undefined || value === null) {
      this.body = null;
    } else if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
      if (!this.headers.has('Content-Type')) this.headers.set('Content-Type', 'application/octet-stream');
      if (!this.headers.has('Content-Length')) this.headers.set('Content-Length', String(value.byteLength));
      this.body = value as BodyInit;
    } else if (typeof value === 'string') {
      if (!this.headers.has('Content-Type')) this.headers.set('Content-Type', 'text/html; charset=utf-8');
      if (!this.headers.has('Content-Length')) this.headers.set('Content-Length', String(Buffer.byteLength(value)));
      this.body = value;
    } else {
      return this.json(value);
    }
    this.finish();
    return this;
  }

  end(value?: unknown) {
    return this.send(value);
  }

  on(event: string, listener: () => void) {
    this.listeners[event] = [...(this.listeners[event] || []), listener];
    if (this.finished && (event === 'finish' || event === 'close')) listener();
    return this;
  }

  finish() {
    if (this.finished) return;
    this.finished = true;
    for (const event of ['finish', 'close']) {
      for (const listener of this.listeners[event] || []) listener();
    }
  }
}

const routes: Route[] = [
  { method: 'GET', path: '/health', controller: 'health', action: 'handle' },

  { method: 'GET', path: '/images/metadata', inline: (req, res) => res.json({ endpoint: '/api/images/metadata', method: 'POST', description: 'Extract EXIF metadata, dimensions, color space, and file format from an image', contentType: 'multipart/form-data', fields: { image: 'File (single image)' } }) },
  { method: 'POST', path: '/images/metadata', controller: 'image', action: 'getImageMetadata', auth: 'optional', upload: { field: 'image', maxFiles: 1 } },
  { method: 'GET', path: '/images/process', inline: (req, res) => res.json({ endpoint: '/api/images/process', method: 'POST', description: 'Process, resize, compress, crop, and convert a single image file', contentType: 'multipart/form-data', queryParams: { responseType: 'json | binary (default: binary)' }, fields: { image: 'File (required)', width: 'number (optional)', height: 'number (optional)', scale: 'number (optional)', format: 'webp | jpeg | png | avif | gif (optional)', quality: 'number 1-100 (optional)' } }) },
  { method: 'POST', path: '/images/process', controller: 'image', action: 'processImage', auth: 'optional', upload: { field: 'image', maxFiles: 1 } },
  { method: 'GET', path: '/images/batch', inline: (req, res) => res.json({ endpoint: '/api/images/batch', method: 'POST', description: 'Batch process, resize, and compress up to 50 images in parallel', contentType: 'multipart/form-data', queryParams: { responseType: 'json | zip (default: zip)' }, fields: { images: 'File[] (up to 50 files, required)', width: 'number (optional)', height: 'number (optional)', scale: 'number (optional)', format: 'webp | jpeg | png | avif (optional)', quality: 'number 1-100 (optional)' } }) },
  { method: 'POST', path: '/images/batch', controller: 'image', action: 'processBatch', auth: 'optional', upload: { field: 'images', maxFiles: 50 } },
  { method: 'POST', path: '/images/fetch-url', inline: fetchRemoteImage, limiter: 'url' },

  { method: 'GET', path: '/auth/register', limiter: 'auth', inline: (req, res) => res.json({ endpoint: '/api/auth/register', method: 'POST', description: 'Register a new user account with email and password', contentType: 'application/json', body: { email: 'string (required)', password: 'string (min 6 characters, required)', name: 'string (optional)' } }) },
  { method: 'POST', path: '/auth/register', controller: 'auth', action: 'handleRegister', limiter: 'auth' },
  { method: 'GET', path: '/auth/login', limiter: 'auth', inline: (req, res) => res.json({ endpoint: '/api/auth/login', method: 'POST', description: 'Log in with existing credentials to receive a JWT bearer token', contentType: 'application/json', body: { email: 'string (required)', password: 'string (required)' } }) },
  { method: 'POST', path: '/auth/login', controller: 'auth', action: 'handleLogin', limiter: 'auth' },
  { method: 'GET', path: '/auth/me', controller: 'auth', action: 'handleGetMe', auth: 'required', limiter: 'auth' },
  { method: 'PATCH', path: '/auth/profile', controller: 'auth', action: 'handleUpdateProfile', auth: 'required', limiter: 'auth' },
  { method: 'GET', path: '/auth/users', controller: 'auth', action: 'handleGetUsers', auth: 'superadmin', limiter: 'auth' },
  { method: 'PATCH', path: '/auth/users/:id/role', controller: 'auth', action: 'handleUpdateUserRole', auth: 'superadmin', limiter: 'auth' },

  { method: 'GET', path: '/dashboard/stats', controller: 'dashboard', action: 'getStats', auth: 'optional' },
  { method: 'GET', path: '/dashboard/jobs', controller: 'dashboard', action: 'getJobs', auth: 'optional' },
  { method: 'GET', path: '/dashboard/system', controller: 'dashboard', action: 'getSystemInfo', auth: 'superadmin' },
  { method: 'DELETE', path: '/dashboard/jobs', controller: 'dashboard', action: 'handleClearJobs', auth: 'superadmin' },

  { method: 'GET', path: '/admin/settings/ai', controller: 'admin', action: 'handleGetAISettings', auth: 'superadmin' },
  { method: 'POST', path: '/admin/settings/ai', controller: 'admin', action: 'handleSaveAISettings', auth: 'superadmin' },
  { method: 'POST', path: '/admin/settings/ai/test', controller: 'admin', action: 'handleTestAIConnection', auth: 'superadmin' },
  { method: 'POST', path: '/admin/ai/generate-post', controller: 'admin', action: 'handleAIGeneratePost', auth: 'superadmin' },
  { method: 'POST', path: '/admin/ai/generate-image', controller: 'admin', action: 'handleAIGenerateImage', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posts', controller: 'admin', action: 'handleAdminGetPosts', auth: 'superadmin' },
  { method: 'POST', path: '/admin/posts', controller: 'admin', action: 'handleAdminCreatePost', auth: 'superadmin' },
  { method: 'PUT', path: '/admin/posts/:id', controller: 'admin', action: 'handleAdminUpdatePost', auth: 'superadmin' },
  { method: 'DELETE', path: '/admin/posts/:id', controller: 'admin', action: 'handleAdminDeletePost', auth: 'superadmin' },
  { method: 'GET', path: '/admin/contact', controller: 'contact', action: 'handleAdminList', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/status', controller: 'posthog', action: 'handleStatus', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/overview', controller: 'posthog', action: 'handleOverview', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/events', controller: 'posthog', action: 'handleEvents', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/errors', controller: 'posthog', action: 'handleErrors', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/ai', controller: 'posthog', action: 'handleAiUsage', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/flags', controller: 'posthog', action: 'handleFlags', auth: 'superadmin' },
  { method: 'POST', path: '/admin/posthog/flags/:id/:action', controller: 'posthog', action: 'handleSetFlag', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/pages', controller: 'posthog', action: 'handlePages', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/sections', controller: 'posthog', action: 'handleSections', auth: 'superadmin' },
  { method: 'GET', path: '/admin/posthog/inputs', controller: 'posthog', action: 'handleInputs', auth: 'superadmin' },
  { method: 'GET', path: '/admin/hosting/logs', controller: 'posthog', action: 'handleListHostingLogs', auth: 'superadmin' },
  { method: 'GET', path: '/admin/hosting/logs.csv', controller: 'posthog', action: 'handleDownloadHostingLogsCsv', auth: 'superadmin' },
  { method: 'GET', path: '/admin/auth0/status', controller: 'auth0', action: 'handleStatus', auth: 'superadmin' },
  { method: 'GET', path: '/admin/auth0/users', controller: 'auth0', action: 'handleListUsers', auth: 'superadmin' },
  { method: 'GET', path: '/admin/auth0/users/:id', controller: 'auth0', action: 'handleGetUser', auth: 'superadmin' },

  { method: 'GET', path: '/blog/posts', controller: 'blog', action: 'listPosts' },
  { method: 'GET', path: '/blog/categories', controller: 'blog', action: 'listCategories' },
  { method: 'GET', path: '/blog/posts/:slug', controller: 'blog', action: 'getPost' },

  { method: 'GET', path: '/subscription/plans', controller: 'subscription', action: 'handleGetPlans' },
  { method: 'GET', path: '/subscription/webhook', inline: (req, res) => res.json({ endpoint: '/api/subscription/webhook', method: 'POST', description: 'Stripe webhook receiver for asynchronous subscription events' }) },
  { method: 'POST', path: '/subscription/webhook', controller: 'subscription', action: 'handleStripeWebhook' },
  { method: 'GET', path: '/subscription/current', controller: 'subscription', action: 'handleGetSubscription', auth: 'required' },
  { method: 'GET', path: '/subscription/checkout', inline: (req, res) => res.json({ endpoint: '/api/subscription/checkout', method: 'POST', auth: 'Bearer <token> required', description: 'Create a Stripe Checkout session to upgrade plan', contentType: 'application/json', body: { planId: "'pro' | 'business' (required)" } }) },
  { method: 'POST', path: '/subscription/checkout', controller: 'subscription', action: 'handleCreateCheckout', auth: 'required' },
  { method: 'PATCH', path: '/subscription/upgrade', controller: 'subscription', action: 'handleUpgradeSubscription', auth: 'required' },
  { method: 'DELETE', path: '/subscription/cancel', controller: 'subscription', action: 'handleCancelSubscription', auth: 'required' },
  { method: 'GET', path: '/subscription/portal', controller: 'subscription', action: 'handleGetPortalSession', auth: 'required' },

  { method: 'GET', path: '/share/create', inline: (req, res) => res.json({ endpoint: '/api/share/create', method: 'POST', description: 'Create a shareable link/card for an image processing result', contentType: 'application/json', body: { imageData: 'object' } }) },
  { method: 'POST', path: '/share/create', controller: 'share', action: 'handleCreateShare', auth: 'optional' },
  { method: 'GET', path: '/share/user', controller: 'share', action: 'handleGetUserShares', auth: 'required' },
  { method: 'POST', path: '/share/track-share', controller: 'share', action: 'handleTrackShare' },
  { method: 'POST', path: '/share/:shareId/track-click', controller: 'share', action: 'handleTrackUpgradeClick' },
  { method: 'GET', path: '/share/viral-stats', controller: 'share', action: 'handleGetViralStats' },
  { method: 'GET', path: '/share/:shareId', controller: 'share', action: 'handleGetShareableResult' },

  { method: 'GET', path: '/referral/generate', inline: (req, res) => res.json({ endpoint: '/api/referral/generate', method: 'POST', auth: 'Bearer <token> required', description: 'Generate a unique referral code and tracking link for the current user' }) },
  { method: 'POST', path: '/referral/generate', controller: 'referral', action: 'handleGenerateReferral', auth: 'required' },
  { method: 'GET', path: '/referral/stats', controller: 'referral', action: 'handleGetReferralStats', auth: 'required' },
  { method: 'GET', path: '/referral/withdraw', inline: (req, res) => res.json({ endpoint: '/api/referral/withdraw', method: 'POST', auth: 'Bearer <token> required', description: 'Request a withdrawal of accrued referral commission balance', body: { amount: 'number (required)' } }) },
  { method: 'POST', path: '/referral/withdraw', controller: 'referral', action: 'handleWithdrawCommission', auth: 'required' },
  { method: 'GET', path: '/referral/apply', inline: (req, res) => res.json({ endpoint: '/api/referral/apply', method: 'POST', description: 'Apply an invitation or referral code during signup', body: { referralCode: 'string (required)' } }) },
  { method: 'POST', path: '/referral/apply', controller: 'referral', action: 'handleApplyReferral' },
  { method: 'GET', path: '/referral/leaderboard', controller: 'referral', action: 'handleGetTopReferrers' },

  { method: 'GET', path: '/analytics/public', controller: 'analytics', action: 'handleGetPublicAnalytics' },
  { method: 'GET', path: '/analytics/track-event', inline: (req, res) => res.json({ endpoint: '/api/analytics/track-event', method: 'POST', description: 'Track custom front-end telemetry and user interaction events', contentType: 'application/json', body: { eventType: 'string (required)', metadata: 'object (optional)' } }) },
  { method: 'POST', path: '/analytics/track-event', controller: 'analytics', action: 'handleTrackEvent' },
  { method: 'GET', path: '/analytics/revenue', controller: 'analytics', action: 'handleGetRevenueAnalytics', auth: 'superadmin' },
  { method: 'GET', path: '/analytics/acquisition', controller: 'analytics', action: 'handleGetUserAcquisition', auth: 'superadmin' },

  { method: 'GET', path: '/export/imgbb', inline: (req, res) => res.json({ endpoint: '/api/export/imgbb', method: 'POST', description: 'Upload a processed image to imgbb and get a permanent shareable URL back', contentType: 'application/json or multipart/form-data', body: { imageData: 'base64 data URI string OR upload as multipart file', filename: 'string (optional)' }, note: 'Requires IMGBB_API_KEY on the server. For saved history use POST /api/storage/upload.' }) },
  { method: 'POST', path: '/export/imgbb', controller: 'export', action: 'handleImgbbExport', limiter: 'upload', upload: { field: 'file', maxFiles: 1 } },

  { method: 'GET', path: '/storage/status', controller: 'storage', action: 'handleStorageStatus' },
  { method: 'GET', path: '/storage/diagnose', controller: 'storage', action: 'handleStorageDiagnose' },
  { method: 'GET', path: '/storage', inline: (req, res) => res.json({ endpoint: '/api/storage/upload', method: 'POST', description: 'Upload a processed image to imgbb and log hosting metadata', contentType: 'multipart/form-data or application/json', body: { image: 'multipart file field (preferred)', imageData: 'or a base64 data URI string', filename: 'string (optional)', caption: 'string (optional)' }, note: 'Requires IMGBB_API_KEY on the server.' }) },
  { method: 'POST', path: '/storage/upload', controller: 'storage', action: 'handleStorageUpload', limiter: 'upload', auth: 'optional', upload: { field: 'image', maxFiles: 1 } },
  { method: 'DELETE', path: '/storage/hosted', controller: 'storage', action: 'handleDeleteHostedImage', auth: 'required' },
  { method: 'GET', path: '/storage/images', controller: 'storage', action: 'handleListStoredImages', auth: 'required' },
  { method: 'DELETE', path: '/storage/:id', controller: 'storage', action: 'handleDeleteStoredImage', auth: 'required' },
  { method: 'GET', path: '/storage/:id/image', controller: 'storage', action: 'handleServeStoredImage' },

  { method: 'POST', path: '/contact', controller: 'contact', action: 'handleSubmit', auth: 'optional', limiter: 'contact' },
  { method: 'POST', path: '/contact/', controller: 'contact', action: 'handleSubmit', auth: 'optional', limiter: 'contact' },
];

const apiInfo = {
  name: 'Resizer API Engine',
  status: 'online',
  version: '1.0.0',
  documentation: 'https://resizora.com',
  endpoints: {
    health: { method: 'GET', path: '/api/health', desc: 'System health & database status' },
    images: {
      batch: { method: 'POST', path: '/api/images/batch', desc: 'Batch image resize/convert (multipart)', getDocs: true },
      process: { method: 'POST', path: '/api/images/process', desc: 'Single image resize/convert (multipart)', getDocs: true },
      metadata: { method: 'POST', path: '/api/images/metadata', desc: 'Extract EXIF & dimensions (multipart)', getDocs: true },
    },
    auth: {
      login: { method: 'POST', path: '/api/auth/login', desc: 'User login & JWT token' },
      register: { method: 'POST', path: '/api/auth/register', desc: 'User account creation' },
      profile: { method: 'GET', path: '/api/auth/me', desc: 'Current user profile (Auth required)' },
      updateProfile: { method: 'PATCH', path: '/api/auth/profile', desc: 'Update profile details (Auth required)' },
    },
    dashboard: {
      stats: { method: 'GET', path: '/api/dashboard/stats', desc: 'Live metrics & compression volume' },
      jobs: { method: 'GET', path: '/api/dashboard/jobs', desc: 'Recent processed jobs log' },
    },
    blog: {
      posts: { method: 'GET', path: '/api/blog/posts', desc: 'Published articles with pagination' },
      postBySlug: { method: 'GET', path: '/api/blog/posts/:slug', desc: 'Single article by slug' },
    },
    subscription: {
      plans: { method: 'GET', path: '/api/subscription/plans', desc: 'Available pricing tiers' },
      current: { method: 'GET', path: '/api/subscription/current', desc: 'Active subscription (Auth required)' },
      checkout: { method: 'POST', path: '/api/subscription/checkout', desc: 'Create Stripe session (Auth required)' },
    },
    share: {
      create: { method: 'POST', path: '/api/share/create', desc: 'Create viral share card', getDocs: true },
      view: { method: 'GET', path: '/api/share/:shareId', desc: 'Fetch shareable result' },
      viralStats: { method: 'GET', path: '/api/share/viral-stats', desc: 'Top shared results leaderboard' },
    },
    referral: {
      leaderboard: { method: 'GET', path: '/api/referral/leaderboard', desc: 'Top affiliate earners' },
      apply: { method: 'POST', path: '/api/referral/apply', desc: 'Apply referral code' },
      stats: { method: 'GET', path: '/api/referral/stats', desc: 'Affiliate commission stats' },
    },
    analytics: {
      public: { method: 'GET', path: '/api/analytics/public', desc: 'Platform usage totals' },
      track: { method: 'POST', path: '/api/analytics/track-event', desc: 'Telemetry event ingestion' },
    },
    storage: {
      upload: { method: 'POST', path: '/api/storage/upload', desc: 'Save processed image to imgbb (hosting metadata is logged)' },
      image: { method: 'GET', path: '/api/storage/:id/image', desc: 'Permanent public image URL (redirects to the CDN)' },
      mine: { method: 'GET', path: '/api/storage/images', desc: 'Saved images for the signed-in user (Auth required)' },
      delete: { method: 'DELETE', path: '/api/storage/:id', desc: 'Forget a saved image record (Auth required)' },
      status: { method: 'GET', path: '/api/storage/status', desc: 'Hosting & database readiness probe' },
    },
    export: {
      imgbb: { method: 'POST', path: '/api/export/imgbb', desc: 'Upload a processed image to imgbb' },
    },
  },
};

function setCommonHeaders(request: Request, response: CompatResponse) {
  response.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'SAMEORIGIN');
  response.setHeader('Referrer-Policy', 'no-referrer');

  const origin = request.headers.get('origin');
  response.headers.append('Vary', 'Origin');
  if (origin && allowedOrigin(origin)) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Original-Size, X-Processed-Size, X-Processing-Time-Ms');
  }
}

function allowedOrigin(origin: string) {
  const normalize = (value: string) => value.trim().replace(/\/+$/, '');
  const configured = [
    ...(process.env.CORS_ORIGIN || '').split(','),
    process.env.FRONTEND_URL || '',
    'https://resizer-ai.vercel.app',
    'https://resizer-pi-tan.vercel.app',
    'http://localhost:3000',
  ].map(normalize).filter(Boolean);
  const normalized = normalize(origin);
  return configured.includes(normalized) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(normalized);
}

function queryObject(url: URL) {
  const query: Record<string, any> = {};
  for (const [key, value] of url.searchParams) {
    if (Object.prototype.hasOwnProperty.call(query, key)) {
      query[key] = Array.isArray(query[key]) ? [...query[key], value] : [query[key], value];
    } else {
      query[key] = value;
    }
  }
  return query;
}

function routeMatch(route: Route, pathname: string) {
  const expected = route.path.split('/').filter(Boolean);
  const actual = pathname.split('/').filter(Boolean);
  if (expected.length !== actual.length) return null;
  const params: Record<string, string> = {};
  for (let index = 0; index < expected.length; index += 1) {
    if (expected[index].startsWith(':')) {
      try {
        params[expected[index].slice(1)] = decodeURIComponent(actual[index]);
      } catch {
        return null;
      }
    } else if (expected[index] !== actual[index]) {
      return null;
    }
  }
  return params;
}

function assignFormField(target: Record<string, any>, key: string, value: string) {
  const path = key.match(/^[^[\]]+|(?<=\[)[^[\]]*(?=\])/g) || [key];
  if (path.some((part) => ['__proto__', 'prototype', 'constructor'].includes(part))) return;
  let node: any = target;
  path.forEach((part, index) => {
    const last = index === path.length - 1;
    const arrayKey = part === '';
    const actualKey = arrayKey ? String(Object.keys(node).length) : part;
    if (last) {
      if (arrayKey) {
        if (!Array.isArray(node)) return;
        node.push(value);
      } else if (Object.prototype.hasOwnProperty.call(node, actualKey)) {
        node[actualKey] = Array.isArray(node[actualKey]) ? [...node[actualKey], value] : [node[actualKey], value];
      } else {
        node[actualKey] = value;
      }
      return;
    }
    if (node[actualKey] == null || typeof node[actualKey] !== 'object') {
      node[actualKey] = path[index + 1] === '' ? [] : {};
    }
    node = node[actualKey];
  });
}

async function parseBody(request: Request, req: any, route?: Route, multipart = false) {
  req.body = {};
  const contentType = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() || '';
  if (multipart) {
    if (!contentType.startsWith('multipart/form-data')) return;
    let form: FormData;
    try {
      form = await request.formData();
    } catch {
      const error: any = new Error('Multipart: Boundary not found');
      error.status = 400;
      throw error;
    }
    const files: any[] = [];
    for (const [field, value] of form.entries()) {
      if (typeof value !== 'string') {
        if (files.length >= route!.upload!.maxFiles) {
          const error: any = new Error('Too many files');
          error.code = 'LIMIT_FILE_COUNT';
          throw error;
        }
        if (field !== route!.upload!.field) {
          const error: any = new Error(`Unexpected field`);
          error.code = 'LIMIT_UNEXPECTED_FILE';
          throw error;
        }
        const bytes = Buffer.from(await value.arrayBuffer());
        const maxFileSize = (Number.parseInt(process.env.MAX_FILE_SIZE_MB || '50', 10) || 50) * 1024 * 1024;
        if (bytes.length > maxFileSize) {
          const error: any = new Error('File too large');
          error.code = 'LIMIT_FILE_SIZE';
          throw error;
        }
        if (!value.type.startsWith('image/')) {
          throw new Error(`Unsupported file format: ${value.type}. Only image files are accepted.`);
        }
        files.push({ fieldname: field, originalname: value.name, encoding: '7bit', mimetype: value.type, size: bytes.length, buffer: bytes });
      } else {
        assignFormField(req.body, field, value);
      }
    }
    if (route!.upload!.maxFiles === 1) req.file = files[0];
    else req.files = files;
    return;
  }

  if (contentType === 'application/json' || contentType.endsWith('+json')) {
    const bytes = await request.arrayBuffer();
    if (bytes.byteLength > 10 * 1024 * 1024) {
      const error: any = new Error('request entity too large');
      error.status = 413;
      error.name = 'PayloadTooLargeError';
      throw error;
    }
    if (!bytes.byteLength) return;
    try {
      req.body = JSON.parse(new TextDecoder().decode(bytes));
    } catch (cause: any) {
      const error: any = new Error(cause.message || 'Unexpected end of JSON input');
      error.status = 400;
      error.name = 'SyntaxError';
      throw error;
    }
  } else if (contentType === 'application/x-www-form-urlencoded') {
    const text = await request.text();
    if (Buffer.byteLength(text) > 10 * 1024 * 1024) {
      const error: any = new Error('request entity too large');
      error.status = 413;
      error.name = 'PayloadTooLargeError';
      throw error;
    }
    const body: Record<string, any> = {};
    new URLSearchParams(text).forEach((value, key) => assignFormField(body, key, value));
    req.body = body;
  } else if (route?.path === '/subscription/webhook' && contentType === 'application/json') {
    req.body = Buffer.from(await request.arrayBuffer());
  }
}

type LimitState = { resetAt: number; count: number };
const rateBuckets = new Map<string, LimitState>();
const rateLimits = {
  auth: { windowMs: 15 * 60 * 1000, limit: 20, message: 'Too many authentication attempts. Please try again later.' },
  contact: { windowMs: 15 * 60 * 1000, limit: 5, message: 'Too many messages sent. Please try again later.' },
  url: { windowMs: 10 * 60 * 1000, limit: 40, message: 'Too many URL imports. Please wait a moment.' },
  upload: { windowMs: 15 * 60 * 1000, limit: 60, message: 'Too many upload requests from your session. Please wait a moment and try again.' },
};

function checkRateLimit(kind: keyof typeof rateLimits, req: any, response: CompatResponse) {
  const config = rateLimits[kind];
  const key = kind === 'auth' ? `${kind}:${req.ip}` : `${kind}:${req.ip}`;
  const now = Date.now();
  let bucket = rateBuckets.get(key);
  if (!bucket || now >= bucket.resetAt) {
    bucket = { resetAt: now + config.windowMs, count: 0 };
    rateBuckets.set(key, bucket);
  }
  bucket.count += 1;
  const seconds = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
  response.setHeader('RateLimit', `${config.limit};w=${Math.ceil(config.windowMs / 1000)};policy="${config.limit};w=${Math.ceil(config.windowMs / 1000)}"`);
  response.setHeader('RateLimit-Policy', `${config.limit};w=${Math.ceil(config.windowMs / 1000)}`);
  if (bucket.count <= config.limit) return true;
  response.setHeader('Retry-After', seconds);
  if (kind === 'contact') {
    response.status(429).json({ success: false, message: config.message });
  } else if (kind === 'upload') {
    response.status(429).json({ success: false, error: 'TooManyRequests', message: config.message });
  } else {
    response.status(429).json({ error: 'TooManyRequests', message: config.message });
  }
  return false;
}

async function runAuth(req: any, response: CompatResponse, kind: Route['auth']) {
  if (!kind) return true;
  const middleware = require('../../server/middleware/auth.middleware');
  const next = () => undefined;
  if (kind === 'optional') {
    middleware.optionalAuth(req, response, next);
    return !response.finished;
  }
  middleware.authenticateToken(req, response, next);
  if (response.finished) return false;
  if (kind === 'superadmin') middleware.requireRole('superadmin')(req, response, next);
  return !response.finished;
}

function parseError(error: any, req: any) {
  const status = error?.code === 'LIMIT_FILE_SIZE' ? 413 : (error?.status || error?.statusCode || 500);
  if (status >= 500) {
    try {
      require('../../server/services/posthog.service').trackException({
        distinctId: req.user?.id != null ? String(req.user.id) : 'anonymous',
        source: 'next-api',
        type: error?.name || 'Error',
        message: error?.message,
        stack: error?.stack,
        extra: { status, method: req.method, path: req.originalUrl },
      });
    } catch {
      // Error tracking must never prevent an API response.
    }
  }
  return {
    status,
    body: {
      error: status >= 500 ? 'InternalServerError' : (error?.name || 'RequestError'),
      message: status >= 500 && process.env.NODE_ENV === 'production'
        ? 'An unexpected error occurred during processing.'
        : (error?.message || 'An unexpected error occurred during processing'),
      ...(process.env.NODE_ENV === 'development' && { stack: error?.stack }),
    },
  };
}

async function dispatchBlog(action: string, req: any, response: CompatResponse) {
  const service = controller('blog');
  try {
    if (action === 'listPosts') {
      const { page, limit, search, category } = req.query;
      const result = await service.getBlogPosts({ page, limit, search, category, publishedOnly: true });
      return response.status(200).json({ success: true, data: result });
    }
    if (action === 'listCategories') {
      const result = await service.getBlogCategories();
      return response.status(200).json({ success: true, data: result });
    }
    const post = await service.getPostBySlug(req.params.slug);
    if (!post) return response.status(404).json({ success: false, message: 'Article not found.' });
    return response.status(200).json({ success: true, data: post, relatedPosts: post.relatedPosts || [] });
  } catch (error: any) {
    if (action === 'listPosts') {
      console.error('[Blog API /posts error]', error.message);
      return response.status(500).json({ success: false, message: 'Unable to load blog posts.' });
    }
    if (action === 'listCategories') {
      console.error('[Blog API /categories error]', error.message);
      return response.status(500).json({ success: false, message: 'Unable to load categories.' });
    }
    console.error(`[Blog API /posts/${req.params.slug} error]`, error.message);
    return response.status(500).json({ success: false, message: 'Unable to load the requested article.' });
  }
}

function documentationHtml() {
  const rows: any[] = [];
  Object.entries(apiInfo.endpoints).forEach(([category, value]: [string, any]) => {
    if (value.method) rows.push({ category, ...value });
    else Object.entries(value).forEach(([sub, item]: [string, any]) => rows.push({ category: `${category}.${sub}`, ...item }));
  });
  const color = (method: string) => method === 'GET' ? '#3b82f6' : method === 'POST' ? '#10b981' : ['PATCH', 'PUT'].includes(method) ? '#f59e0b' : '#ef4444';
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><title>Resizer API Engine — Developer Portal</title><style>*{box-sizing:border-box;margin:0;padding:0}body{font-family:system-ui,sans-serif;background:#09090b;color:#f4f4f5;line-height:1.5;padding:2rem 1rem}.container{max-width:900px;margin:auto}header{border-bottom:1px solid #27272a;padding-bottom:1.5rem;margin-bottom:2rem}h1{font-size:1.5rem}p,.desc,footer{color:#a1a1aa}a{color:#60a5fa}table{width:100%;border-collapse:collapse;background:#18181b}th,td{text-align:left;padding:.75rem 1rem;border-bottom:1px solid #27272a}th{background:#27272a;color:#a1a1aa}footer{text-align:center;margin-top:2rem;font-size:.8rem}</style></head><body><main class="container"><header><h1>⚡ Resizer API Engine <span>● Online</span></h1><p>High-performance image processing, conversion, and monetization services</p></header><table><thead><tr><th>Method</th><th>Endpoint</th><th>Description</th></tr></thead><tbody>${rows.map((row) => `<tr><td style="color:${color(row.method)}">${row.method}</td><td><a href="${row.path.replace(/:[a-zA-Z]+/g, 'sample')}"><code>${row.path}</code></a></td><td class="desc">${row.desc}</td></tr>`).join('')}</tbody></table><footer>Resizer Engine v1.0.0 · <a href="https://resizora.com">Resizora</a> · JSON format available via <code>Accept: application/json</code></footer></main></body></html>`;
}

function portalResponse(req: any, response: CompatResponse) {
  const expectedUser = process.env.API_DOCS_USER;
  const expectedPassword = process.env.API_DOCS_PASSWORD;
  if (!expectedUser || !expectedPassword) {
    return response.status(503).json({
      error: 'ServiceUnavailable',
      message: 'The API portal is unavailable until API_DOCS_USER and API_DOCS_PASSWORD are configured.',
    });
  }

  const authorization = req.headers.authorization || '';
  if (!authorization.startsWith('Basic ')) {
    response.setHeader('WWW-Authenticate', 'Basic realm="Protected Resizer API Portal"');
    return response.status(401).send('<!DOCTYPE html><html><head><title>Authentication Required</title></head><body style="background:#09090b;color:#f4f4f5;font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0"><div style="max-width:380px;padding:2rem;background:#18181b;border:1px solid #27272a;border-radius:12px"><h2 style="color:#ef4444">🔒 Protected API Portal</h2><p style="color:#a1a1aa">Sign in with your administrator credentials to access the API Explorer.</p><button onclick="location.reload()">Sign In</button></div></body></html>');
  }
  const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8');
  const separator = decoded.indexOf(':');
  if (decoded.slice(0, separator) !== expectedUser || decoded.slice(separator + 1) !== expectedPassword) {
    response.setHeader('WWW-Authenticate', 'Basic realm="Protected Resizer API Portal"');
    return response.status(401).send('Invalid credentials. Access denied.');
  }
  const acceptsHtml = String(req.headers.accept || '').includes('text/html') && req.headers['sec-fetch-dest'] === 'document';
  if (acceptsHtml) {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    return response.send(documentationHtml());
  }
  return response.json(apiInfo);
}

export async function handleApiRequest(request: Request) {
  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '') || '/';
  const method = request.method.toUpperCase();
  const response = new CompatResponse();
  setCommonHeaders(request, response);

  const req: any = {
    method,
    originalUrl: `${url.pathname}${url.search}`,
    path: url.pathname,
    query: queryObject(url),
    params: {},
    headers: Object.fromEntries(request.headers.entries()),
    body: {},
    user: undefined,
    ip: request.headers.get('x-forwarded-for')?.split(',')[0].trim() || '127.0.0.1',
    protocol: url.protocol.slice(0, -1),
  };

  if (method === 'OPTIONS') {
    const allowedMethods = 'GET,POST,PUT,PATCH,DELETE,OPTIONS';
    const allowedHeaders = 'Content-Type,Authorization,X-Requested-With,X-CSRF-Token,Accept,Accept-Version,Content-Length,Content-MD5,Date,X-Api-Version';
    response.setHeader('Access-Control-Allow-Methods', allowedMethods);
    response.setHeader('Access-Control-Allow-Headers', allowedHeaders);
    response.setHeader('Content-Length', '0');
    response.status(204).send();
    return toResponse(response, method);
  }

  let matched: Route | undefined;
  if (pathname !== '/api' && pathname !== '/api/') {
    for (const candidate of routes) {
      if (!candidate.path || candidate.method !== (method === 'HEAD' ? 'GET' : method)) continue;
      const localPath = pathname.startsWith('/api/') ? pathname.slice(4) : pathname === '/api' ? '/' : pathname;
      const params = routeMatch(candidate, localPath);
      if (params) {
        matched = candidate;
        req.params = params;
        break;
      }
    }
  }

  const isPortal = pathname === '/api' || pathname === '/api/';
  try {
    {
      const rawBodyRoute = matched?.path === '/subscription/webhook' && method === 'POST';
      if (rawBodyRoute && request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json') {
        req.body = Buffer.from(await request.arrayBuffer());
      } else {
        await parseBody(request, req, matched, false);
      }
    }

    if (isPortal && (method === 'GET' || method === 'HEAD')) {
      portalResponse(req, response);
    } else if (!matched) {
      if ((pathname === '/api/auth' || pathname.startsWith('/api/auth/')) &&
        !checkRateLimit('auth', req, response)) {
        return toResponse(response, method);
      }
      response.status(404).json({
        error: 'Not Found',
        message: `Cannot ${method} ${req.originalUrl}`,
        hint: 'Check the requested URL and HTTP method (GET vs POST). Visit GET / for the list of available endpoints.',
      });
    } else {
      const limiter = matched.limiter ||
        ((pathname === '/api/auth' || pathname.startsWith('/api/auth/')) ? 'auth' : undefined);
      if (limiter && !checkRateLimit(limiter, req, response)) {
        return toResponse(response, method);
      }
      if (matched.limiter === 'upload') {
        const maxActive = Number(process.env.UPLOAD_CONCURRENCY) || 3;
        if (!await acquireUploadSlot(maxActive, response)) return toResponse(response, method);
      }
      try {
        if (!await runAuth(req, response, matched.auth)) return toResponse(response, method);

        if (matched.path === '/images/metadata' || matched.path === '/images/process' || matched.path === '/images/batch') {
          const quota = require('../../server/middleware/quota.middleware').checkQuotaOptional;
          let quotaError: any;
          await quota(req, response, (error?: any) => { quotaError = error; });
          if (quotaError) throw quotaError;
          if (response.finished) return toResponse(response, method);
        }

        if (matched.upload) await parseBody(request, req, matched, true);

        if (matched.inline) {
          await matched.inline(req, response);
        } else if (matched.controller === 'health') {
          await handleHealth(response);
        } else if (matched.controller === 'blog') {
          await dispatchBlog(matched.action!, req, response);
        } else {
          const handler = controller(matched.controller!)[matched.action!];
          let nextError: any;
          await handler(req, response, (error?: any) => { nextError = error; });
          if (nextError) throw nextError;
        }
      } finally {
        if (matched.limiter === 'upload') releaseUploadSlot();
      }
    }
  } catch (error: any) {
    if (!response.finished) {
      const parsed = parseError(error, req);
      response.status(parsed.status).json(parsed.body);
    }
  }
  return toResponse(response, method);
}

let activeUploads = 0;
const uploadWaiters: Array<() => void> = [];

function acquireUploadSlot(max: number, response: CompatResponse) {
  if (activeUploads < max) {
    activeUploads += 1;
    return true;
  }
  const maxQueue = Number(process.env.UPLOAD_QUEUE_MAX) || 40;
  const waitMs = Number(process.env.UPLOAD_QUEUE_WAIT_MS) || 20000;
  if (uploadWaiters.length >= maxQueue) {
    response.status(503).json({
      success: false,
      error: 'ServerBusy',
      message: 'The upload queue is full. Please retry in a moment.',
    });
    return false;
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const waiter = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      activeUploads += 1;
      resolve(true);
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      const index = uploadWaiters.indexOf(waiter);
      if (index !== -1) uploadWaiters.splice(index, 1);
      response.status(503).json({
        success: false,
        error: 'ServerBusy',
        message: 'Upload service is busy — your request waited too long. It will retry automatically.',
      });
      resolve(false);
    }, waitMs);
    uploadWaiters.push(waiter);
  });
}

function releaseUploadSlot() {
  const next = uploadWaiters.shift();
  if (next) next();
  else activeUploads = Math.max(0, activeUploads - 1);
}

async function handleHealth(response: CompatResponse) {
  const { pool } = require('../../server/config/db');
  const sharp = require('sharp');
  let dbStatus = 'disconnected';
  let dbError: string | null = null;
  let pingLatencyMs: number | null = null;
  try {
    const start = Date.now();
    const connection = await pool.getConnection();
    await connection.ping();
    connection.release();
    pingLatencyMs = Date.now() - start;
    dbStatus = 'connected';
  } catch (error: any) {
    dbStatus = 'error';
    dbError = error.message;
  }
  const healthy = dbStatus === 'connected';
  const memory = process.memoryUsage();
  const uptime = Math.floor(process.uptime());
  const hours = Math.floor(uptime / 3600);
  const minutes = Math.floor((uptime % 3600) / 60);
  const seconds = uptime % 60;
  response.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'resizer-backend',
    database: {
      status: dbStatus,
      host: process.env.DB_HOST || 'localhost',
      port: Number.parseInt(process.env.DB_PORT || '', 10) || 3306,
      name: process.env.DB_NAME || 'nextjs_app',
      latencyMs: pingLatencyMs,
      ...(dbError && { error: dbError }),
    },
    system: {
      uptimeSeconds: uptime,
      uptimeHuman: `${hours}h ${minutes}m ${seconds}s`,
      memory: {
        rssMb: Math.round(memory.rss / 1024 / 1024),
        heapUsedMb: Math.round(memory.heapUsed / 1024 / 1024),
        heapTotalMb: Math.round(memory.heapTotal / 1024 / 1024),
      },
      nodeVersion: process.version,
      sharpVersion: sharp.versions ? sharp.versions.sharp : 'unknown',
      libvipsVersion: sharp.versions ? sharp.versions.vips : 'unknown',
    },
    timestamp: new Date().toISOString(),
    environment: process.env.NODE_ENV || 'development',
  });
}

function toResponse(response: CompatResponse, method: string) {
  const headers = response.headers;
  const body = method === 'HEAD' || response.statusCode === 204 || response.statusCode === 304
    ? null
    : response.body;
  return new Response(body, { status: response.statusCode, headers });
}

const MAX_REMOTE_BYTES = 25 * 1024 * 1024;
const REMOTE_TIMEOUT_MS = 20000;
const MAX_REMOTE_REDIRECTS = 3;

function isBlockedIp(ip: string) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) || (a === 192 && b === 0) || a >= 224;
  }
  if (net.isIPv6(ip)) {
    const value = ip.toLowerCase();
    if (value === '::' || value === '::1') return true;
    if (value.startsWith('::ffff:')) return isBlockedIp(value.slice(7));
    return /^fe[89ab]/.test(value) || /^f[cd]/.test(value);
  }
  return true;
}

async function assertPublicUrl(rawUrl: string) {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    const error: any = new Error('That does not look like a valid URL.');
    error.status = 400;
    throw error;
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) {
    const error: any = new Error('Only http:// and https:// URLs are supported.');
    error.status = 400;
    throw error;
  }
  if (parsed.username || parsed.password) {
    const error: any = new Error('URLs with embedded credentials are not allowed.');
    error.status = 400;
    throw error;
  }
  let addresses: Array<{ address: string }>;
  try {
    addresses = await lookup(parsed.hostname, { all: true }) as Array<{ address: string }>;
  } catch {
    const error: any = new Error(`Could not resolve ${parsed.hostname}.`);
    error.status = 400;
    throw error;
  }
  if (!addresses.length || addresses.some((address) => isBlockedIp(address.address))) {
    const error: any = new Error('Blocked: URLs pointing at private or local addresses are not allowed.');
    error.status = 403;
    throw error;
  }
  return parsed;
}

function getImageTargetUrl(rawUrl: string) {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return rawUrl;
  }

  const isGoogleImageResult =
    parsed.pathname === '/imgres' &&
    /(^|\.)google\.(?:[a-z]{2,3})(?:\.[a-z]{2})?$/.test(parsed.hostname);
  if (!isGoogleImageResult) return rawUrl;

  const imageUrl = parsed.searchParams.get('imgurl');
  if (!imageUrl) {
    const error: any = new Error('That Google Images link does not include a direct image URL. Copy the image address or paste the image URL directly.');
    error.status = 400;
    throw error;
  }
  return imageUrl;
}

async function fetchRemoteImage(req: any, response: CompatResponse) {
  const rawUrl = String(req.body?.url || '').trim();
  if (!rawUrl) return response.status(400).json({ success: false, error: 'Please provide a URL.' });
  let target: URL;
  try {
    target = await assertPublicUrl(getImageTargetUrl(rawUrl));
  } catch (error: any) {
    return response.status(error.status || 400).json({ success: false, error: error.message });
  }
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), REMOTE_TIMEOUT_MS);
  try {
    let upstream: Response | null = null;
    for (let hop = 0; hop <= MAX_REMOTE_REDIRECTS; hop += 1) {
      upstream = await fetch(target.toString(), {
        redirect: 'manual',
        signal: abort.signal,
        headers: { 'User-Agent': 'Resizora/1.0 (+image-proxy)', Accept: 'image/*' },
      });
      if (upstream.status < 300 || upstream.status >= 400) break;
      const location = upstream.headers.get('location');
      if (!location) return response.status(502).json({ success: false, error: 'The image host returned an unusable redirect.' });
      if (hop === MAX_REMOTE_REDIRECTS) return response.status(502).json({ success: false, error: 'Too many redirects while fetching the image.' });
      target = await assertPublicUrl(new URL(location, target).toString());
    }
    if (!upstream || !upstream.ok) {
      return response.status(502).json({ success: false, error: `The image host replied with HTTP ${upstream ? upstream.status : 'no response'}.` });
    }
    const contentType = upstream.headers.get('content-type') || '';
    if (!contentType.toLowerCase().startsWith('image/')) {
      return response.status(415).json({ success: false, error: `That URL does not return an image (content-type: ${contentType || 'unknown'}).` });
    }
    if (Number(upstream.headers.get('content-length') || 0) > MAX_REMOTE_BYTES) {
      return response.status(413).json({ success: false, error: 'That image is larger than 25 MB.' });
    }
    const bytes = Buffer.from(await upstream.arrayBuffer());
    if (bytes.length > MAX_REMOTE_BYTES) return response.status(413).json({ success: false, error: 'That image is larger than 25 MB.' });
    response.set({
      'Content-Type': contentType,
      'Content-Length': bytes.length,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    });
    return response.send(bytes);
  } catch (error: any) {
    const aborted = error?.name === 'AbortError';
    return response.status(502).json({
      success: false,
      error: aborted ? `The image host did not respond within ${REMOTE_TIMEOUT_MS / 1000}s.` : `Could not fetch that image: ${error.message}`,
    });
  } finally {
    clearTimeout(timer);
  }
}
