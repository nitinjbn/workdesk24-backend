import cacheConfig from './cache';
import dashboardConfig from './dashboard';

export const APP_HOST_SETTINGS = [
  'orderShareHeaderText',
  'orderShareFooterText',
  'allowOrderEdit',
  'visitRequiredActions',
  'visitAtLeastOneRequiredActions',
] as const;

export const SUPPORTED_DASHBOARD_QUICK_LINKS = [
  { actionKey: 'VISIT', label: 'Visit', displayOrder: 1 },
  { actionKey: 'BEAT_PLAN', label: 'Beat Plan', displayOrder: 2 },
  { actionKey: 'VISIT_PLAN', label: 'Visit Plan', displayOrder: 3 },
  { actionKey: 'MY_TASKS', label: 'My Tasks', displayOrder: 4 },
  { actionKey: 'ORDER', label: 'Order', displayOrder: 5 },
  { actionKey: 'PAYMENT', label: 'Payment', displayOrder: 6 },
  { actionKey: 'FEEDBACK', label: 'Feedback', displayOrder: 7 },
  { actionKey: 'IMAGES', label: 'Images', displayOrder: 8 },
  { actionKey: 'LEAVE', label: 'Leave', displayOrder: 9 },
] as const;

export interface DashboardQuickLink {
  actionKey: typeof SUPPORTED_DASHBOARD_QUICK_LINKS[number]['actionKey'];
  label: string;
  isVisible: boolean;
  displayOrder: number;
}

export const DEFAULT_DASHBOARD_QUICK_LINKS: { quickLinks: DashboardQuickLink[] } = {
  quickLinks: SUPPORTED_DASHBOARD_QUICK_LINKS.map((link) => ({ ...link, isVisible: true })),
};

export const CONFIG = {
  APP_CONFIG: {
    NAME: process.env.APP_NAME || 'WorkDesk24',
  },
  CACHE: cacheConfig,
  DASHBOARD: dashboardConfig,
  REPORTING: {
    TIMEZONE: 'Asia/Kolkata',
    DATE_FORMAT: 'DD-MMM-YYYY',
    TIME_FORMAT: 'hh:mm A',
    DATE_TIME_FORMAT: 'DD-MMM-YYYY hh:mm A',
    DEFAUL_MAX_WORKING_HOURS: 12,
  },
  ORDER: {
    // Prefix used when generating order numbers server-side during sync.
    // Override per client via the ORDER_NUMBER_PREFIX env variable.
    NUMBER_PREFIX: process.env.ORDER_NUMBER_PREFIX || 'ORD-',
  },
  LOCATION: {
    GOOGLE_GEOCODING_API_KEY: process.env.GOOGLE_GEOCODING_API_KEY || '',
  },
  AUTH: {
    APP: {
      LOGIN: {
        // Roles allowed to login via /api/v1/auth/login
        ALLOWED_ROLES: ['FIELD_EXECUTIVE'],
      },
    },
    ADMIN_PANEL: {
      LOGIN: {
        // Roles allowed to access admin panel
        ALLOWED_ROLES: ['ADMIN', 'SUPER_ADMIN', 'TEAM_LEAD', 'VIEWER'],
      },
    },
  },
  USER: {
    MOBILE: {
      DEFAULT_COUNTRY: 'IN',
      ALLOWED_TYPES: ['MOBILE', 'FIXED_LINE_OR_MOBILE'],
    },
    GENDER: {
      MALE: 'Male',
      FEMALE: 'Female',
      OTHER: 'Other',
      PREFER_NOT_TO_SAY: 'Prefer not to say',
    },
  },
  WEEKDAY_FLAGS: {
    SUNDAY: 1,
    MONDAY: 2,
    TUESDAY: 4,
    WEDNESDAY: 8,
    THURSDAY: 16,
    FRIDAY: 32,
    SATURDAY: 64,
  },
  NOTIFICATIONS: {
    CHANNELS: {
      EMAIL: 'EMAIL',
      SMS: 'SMS',
      PUSH: 'PUSH',
      WHATSAPP: 'WHATSAPP',
    },
    EMAIL: {
      PROVIDER: (process.env.NOTIFICATIONS_EMAIL_PROVIDER || 'SES').toUpperCase(),
      FROM_NAME: process.env.SES_FROM_NAME || 'Workdesk24',
      FROM_ADDRESS: process.env.SES_FROM_EMAIL || 'noreply@workdesk24.com',
      REPLY_TO: process.env.SES_REPLY_TO || 'noreply@workdesk24.com',
      SES: {
        REGION: process.env.AWS_SES_REGION || process.env.AWS_REGION || 'ap-south-1',
        ACCESS_KEY_ID: process.env.AWS_SES_ACCESS_KEY_ID || process.env.AWS_ACCESS_KEY_ID || '',
        SECRET_ACCESS_KEY:
          process.env.AWS_SES_SECRET_ACCESS_KEY || process.env.AWS_SECRET_ACCESS_KEY || '',
        SESSION_TOKEN: process.env.AWS_SES_SESSION_TOKEN || process.env.AWS_SESSION_TOKEN || '',
      },
    },
    PUSH: {
      PROVIDER: (process.env.NOTIFICATIONS_PUSH_PROVIDER || 'FIREBASE').toUpperCase(),
      FIREBASE: {
        SERVICE_ACCOUNT_PATH: process.env.FIREBASE_SERVICE_ACCOUNT_PATH || '',
      },
    },
    SALES_TEAM_ADDRESS: process.env.NOTIFICATIONS_EMAIL_SALES_TEAM_ADDRESS || 'nitinjbn@gmail.com',
  },
  OTP: {
    AUTH: {
      PURPOSE_KEY: 'AUTH_OTP',
      LABEL: 'Account Verification',
      EMAIL_TEMPLATE: 'AUTH_OTP_EMAIL',
      CODE_LENGTH: 6,
      EXPIRY_MINUTES: 10,
      MAX_ATTEMPTS: 5,
      MAX_RESENDS: 3,
      ALLOW_AUTO_FILL: true, // Whether to allow auto-fill of OTP in client apps
    },
    PASSWORD_RESET: {
      PURPOSE_KEY: 'PASSWORD_RESET',
      LABEL: 'Password Reset',
      EMAIL_TEMPLATE: 'PASSWORD_RESET_EMAIL',
      CODE_LENGTH: 6,
      EXPIRY_MINUTES: 10,
      MAX_ATTEMPTS: 5,
      MAX_RESENDS: 3,
    },
    EMAIL_VERIFICATION: {
      PURPOSE_KEY: 'EMAIL_VERIFICATION',
      LABEL: 'Email Verification',
      EMAIL_TEMPLATE: 'EMAIL_VERIFICATION_EMAIL',
      CODE_LENGTH: 6,
      EXPIRY_MINUTES: 15,
      MAX_ATTEMPTS: 5,
      MAX_RESENDS: 3,
    },
  },
  SKIP_LOGGING_PATH_PATTERNS: ['/background-jobs'], // Paths that should skip API logging, e.g., background job routes
  TASK_SETTINGS: {
    DEFAULT_TASK_NUMBER_PREFIX: 'TASK-',
    DEFAULT_NEXT_TASK_NUMBER: 1,
  },
};
