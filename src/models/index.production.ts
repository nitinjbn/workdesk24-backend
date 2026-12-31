import { Sequelize } from 'sequelize';
import dotenv from 'dotenv';
import { initUser } from './schemas/User';
import { initUserSettings } from './schemas/UserSettings';
import { initHost } from './schemas/Host';
import { initHostSettings } from './schemas/HostSettings';
import { initHostSubscription } from './schemas/HostSubscription';
import { initSubscriptionCycle } from './schemas/SubscriptionCycle';
import { initRole } from './schemas/Role';
import { initPermission } from './schemas/Permission';
import { initRolePermission } from './schemas/RolePermission';
import { initUserPermission } from './schemas/UserPermission';
import { initInquiry } from './schemas/Inquiry';
import { initAttendance } from './schemas/Attendance';
import { initGpsHistory } from './schemas/GpsHistory';
import { initVisit } from './schemas/Visit';
import { initOrder } from './schemas/Order';
import { initOrderProduct } from './schemas/OrderProduct';
import { initPayment } from './schemas/Payment';
import { initFeedback } from './schemas/Feedback';
import { initImage } from './schemas/Image';
import { initCustomer } from './schemas/Customer';
import { initUserRefreshToken } from './schemas/UserRefreshToken';
import { initUserRefreshTokenHistory } from './schemas/UserRefreshTokenHistory';
import { initAdminSwitchSession } from './schemas/AdminSwitchSession';
import { initAdminHostSwitchAudit } from './schemas/AdminHostSwitchAudit';
import { initAdminSwitchHandoff } from './schemas/AdminSwitchHandoff';
import { initDesignation } from './schemas/Designation';
import config, { logger } from '../config/database';
import {
  DatabaseConnectionManager,
  type ConnectionMetrics,
  type HealthCheckResult,
} from '../shared/database/connection-manager';
import { initCustomerMedia } from './schemas/CustomerMedia';
import { initCustomerType } from './schemas/CustomerType';
import { initCustomerAttribute } from './schemas/CustomerAttributes';
import { initProduct } from './schemas/Product';
import { initProductBrand } from './schemas/ProductBrands';
import { initProductCategory } from './schemas/ProductCategories';
import { initProductAttribute } from './schemas/ProductAttributes';
import { initProductMedia } from './schemas/ProductMedia';
import { initUOM } from './schemas/UOM';
import { initUserOTP } from './schemas/UserOTP';
import { initUserDevice } from './schemas/UserDevices';
import { initUserDeviceHealth } from './schemas/UserDeviceHealth';
import { initUserOTPDeliveries } from './schemas/UserOTPDeliveries';
import { initUserPushNotifications } from './schemas/UserPushNotifications';
import { initUserDailySummary } from './schemas/UserDailySummary';
import { initVisitSummary } from './schemas/VisitSummary';
import { initApiLog } from './schemas/ApiLog';
import { initActivityLog } from './schemas/ActivityLog';
import { initUserLastLocation } from './schemas/UserLastLocations';
import { initLeaveYear } from './schemas/LeaveYear';
import { initLeaveType } from './schemas/LeaveType';
import { initLeavePolicy } from './schemas/LeavePolicy';
import { initLeavePolicyRule } from './schemas/LeavePolicyRule';
import { initLeavePolicyAssignment } from './schemas/LeavePolicyAssignment';
import { initLeaveRequest } from './schemas/LeaveRequest';
import { initLeaveRequestDay } from './schemas/LeaveRequestDay';
import { initLeaveRequestApproval } from './schemas/LeaveRequestApproval';
import { initLeaveBalance } from './schemas/LeaveBalance';
import { initLeaveBalanceTransaction } from './schemas/LeaveBalanceTransaction';
import { initHoliday } from './schemas/Holiday';
import { initHolidayCalendar } from './schemas/HolidayCalendar';
import { initAttendanceSite } from './schemas/AttendanceSite';
import { initUserAttendanceSite } from './schemas/UserAttendanceSite';
import { initCustomerUserAssignment } from './schemas/CustomerUserAssignment';
import { initTask } from './schemas/Task';
import { initTaskSettings } from './schemas/TaskSettings';
import { initTaskCategory } from './schemas/TaskCategory';
import { initTaskTag } from './schemas/TaskTag';
import { initTaskTagMapping } from './schemas/TaskTagMapping';
import { initTeam } from './schemas/Team';
import { initTeamMember } from './schemas/TeamMember';
import { initTeamAssignmentRule } from './schemas/TeamAssignmentRule';
import { initEmployeeTarget } from './schemas/EmployeeTarget';
import { initEmployeeTargetAssignment } from './schemas/EmployeeTargetAssignment';
import { initEmployeeTargetRevision } from './schemas/EmployeeTargetRevision';
import { initTaskLogs } from './schemas/TaskLogs';
import { initTaskComments } from './schemas/TaskComments';
import { initTaskAttachments } from './schemas/TaskAttachments';
import { initAppRelease } from './schemas/AppRelease';
import { initAppUpgradePolicy } from './schemas/AppUpgradePolicy';
import { initHostFeatures } from './schemas/HostFeatures';
import { initVisitPlan } from './schemas/VisitPlan';
import { initVisitPlanHistory } from './schemas/VisitPlanHistory';
import { initVisitPlanRescheduleOperation } from './schemas/VisitPlanRescheduleOperation';
import { initBeatPlan } from './schemas/BeatPlan';
import { initBeatPlanSchedule } from './schemas/BeatPlanSchedule';
import { initBeatPlanCustomer } from './schemas/BeatPlanCustomer';
import { initBeatPlanArea } from './schemas/BeatPlanArea';
import { initBeatPlanOccurrence } from './schemas/BeatPlanOccurrence';
import { initBeatPlanScheduleRevision } from './schemas/BeatPlanScheduleRevision';
import { initArea } from './schemas/Area';
import { initAreaPolygon } from './schemas/AreaPolygon';
import { initOrderShareTemplate } from './schemas/OrderShareTemplate';
import { initWhatsAppModels } from './schemas/WhatsApp';
import { initScheduledReportCatalogModels } from './schemas/ScheduledReportCatalog';
import { initScheduledReportExecutionModels } from './schemas/ScheduledReportExecution';

dotenv.config();

/**
 * Production-Grade Database Initialization
 * CMM Level 5: Optimizing
 *
 * Features:
 * - Connection pool with optimal configuration
 * - Health monitoring and auto-recovery
 * - Performance metrics
 * - Graceful shutdown
 * - Circuit breaker pattern
 * - Production-safe logging
 */

const env = process.env.NODE_ENV || 'development';
const dbConfig = config[env];

function validateRequiredEnv(): void {
  const requiredVars = ['DB_USER', 'DB_PASSWORD', 'DB_NAME', 'DB_HOST'];
  const missing = requiredVars.filter((varName) => !process.env[varName]);

  if (missing.length > 0) {
    logger.error('Missing required environment variables', {
      missing,
      env,
    });
    throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
  }
}

// Log configuration (without sensitive data)
logger.info('Initializing database connection', {
  env,
  host: dbConfig.host,
  port: dbConfig.port,
  database: dbConfig.database,
  dialect: dbConfig.dialect,
  poolSize: {
    min: dbConfig.pool?.min,
    max: dbConfig.pool?.max,
  },
});

// Create Sequelize instance with production configuration
const sequelize = new Sequelize(
  dbConfig.database!,
  dbConfig.username!,
  dbConfig.password,
  dbConfig
);

// Create connection manager
const connectionManager = new DatabaseConnectionManager(sequelize);

// Initialize all models
const Host = initHost(sequelize);
const HostSettings = initHostSettings(sequelize);
const HostSubscription = initHostSubscription(sequelize);
const Role = initRole(sequelize);
const AppRelease = initAppRelease(sequelize);
const AppUpgradePolicy = initAppUpgradePolicy(sequelize);
const Permission = initPermission(sequelize);
const HostFeatures = initHostFeatures(sequelize);
const VisitPlan = initVisitPlan(sequelize);
const VisitPlanHistory = initVisitPlanHistory(sequelize);
const VisitPlanRescheduleOperation = initVisitPlanRescheduleOperation(sequelize);
const BeatPlan = initBeatPlan(sequelize);
const BeatPlanSchedule = initBeatPlanSchedule(sequelize);
const BeatPlanCustomer = initBeatPlanCustomer(sequelize);
const BeatPlanArea = initBeatPlanArea(sequelize);
const BeatPlanOccurrence = initBeatPlanOccurrence(sequelize);
const BeatPlanScheduleRevision = initBeatPlanScheduleRevision(sequelize);
const Area = initArea(sequelize);
const AreaPolygon = initAreaPolygon(sequelize);
const OrderShareTemplate = initOrderShareTemplate(sequelize);
const RolePermission = initRolePermission(sequelize);
const UserPermission = initUserPermission(sequelize);
const User = initUser(sequelize);
const UserSettings = initUserSettings(sequelize);
const UserDevice = initUserDevice(sequelize);
const UserDeviceHealth = initUserDeviceHealth(sequelize);
const Inquiry = initInquiry(sequelize);
const UserRefreshToken = initUserRefreshToken(sequelize);
const UserRefreshTokenHistory = initUserRefreshTokenHistory(sequelize);
const AdminSwitchSession = initAdminSwitchSession(sequelize);
const AdminHostSwitchAudit = initAdminHostSwitchAudit(sequelize);
const AdminSwitchHandoff = initAdminSwitchHandoff(sequelize);
const Attendance = initAttendance(sequelize);
const GpsHistory = initGpsHistory(sequelize);
const Visit = initVisit(sequelize);
const Order = initOrder(sequelize);
const OrderProduct = initOrderProduct(sequelize);
const Payment = initPayment(sequelize);
const Feedback = initFeedback(sequelize);
const Image = initImage(sequelize);
const Customer = initCustomer(sequelize);
const CustomerMedia = initCustomerMedia(sequelize);
const CustomerType = initCustomerType(sequelize);
const CustomerAttribute = initCustomerAttribute(sequelize);
const CustomerUserAssignment = initCustomerUserAssignment(sequelize);
const Designation = initDesignation(sequelize);
const Product = initProduct(sequelize);
const ProductCategory = initProductCategory(sequelize);
const ProductBrand = initProductBrand(sequelize);
const ProductAttribute = initProductAttribute(sequelize);
const ProductMedia = initProductMedia(sequelize);
const UOM = initUOM(sequelize);
const UserOTP = initUserOTP(sequelize);
const UserOTPDeliveries = initUserOTPDeliveries(sequelize);
const UserPushNotifications = initUserPushNotifications(sequelize);
const UserDailySummary = initUserDailySummary(sequelize);
const VisitSummary = initVisitSummary(sequelize);
const ApiLog = initApiLog(sequelize);
const ActivityLog = initActivityLog(sequelize);
const UserLastLocation = initUserLastLocation(sequelize);
const LeaveYear = initLeaveYear(sequelize);
const LeaveType = initLeaveType(sequelize);
const LeavePolicy = initLeavePolicy(sequelize);
const LeavePolicyRule = initLeavePolicyRule(sequelize);
const LeavePolicyAssignment = initLeavePolicyAssignment(sequelize);
const LeaveRequest = initLeaveRequest(sequelize);
const LeaveRequestApproval = initLeaveRequestApproval(sequelize);
const LeaveRequestDay = initLeaveRequestDay(sequelize);
const LeaveBalance = initLeaveBalance(sequelize);
const LeaveBalanceTransaction = initLeaveBalanceTransaction(sequelize);
const Holiday = initHoliday(sequelize);
const HolidayCalendar = initHolidayCalendar(sequelize);
const AttendanceSite = initAttendanceSite(sequelize);
const UserAttendanceSite = initUserAttendanceSite(sequelize);
const SubscriptionCycle = initSubscriptionCycle(sequelize);
const Task = initTask(sequelize);
const TaskSettings = initTaskSettings(sequelize);
const TaskCategory = initTaskCategory(sequelize);
const TaskTag = initTaskTag(sequelize);
const TaskTagMapping = initTaskTagMapping(sequelize);
const Team = initTeam(sequelize);
const TeamMember = initTeamMember(sequelize);
const TeamAssignmentRule = initTeamAssignmentRule(sequelize);
const EmployeeTarget = initEmployeeTarget(sequelize);
const EmployeeTargetAssignment = initEmployeeTargetAssignment(sequelize);
const EmployeeTargetRevision = initEmployeeTargetRevision(sequelize);
const whatsAppModels = initWhatsAppModels(sequelize);
const scheduledReportCatalogModels = initScheduledReportCatalogModels(sequelize);
const scheduledReportExecutionModels = initScheduledReportExecutionModels(sequelize);
const TaskLogs = initTaskLogs(sequelize);
const TaskComments = initTaskComments(sequelize);
const TaskAttachments = initTaskAttachments(sequelize);
// Store models in an object
const db: any = {
  ...whatsAppModels,
  ...scheduledReportCatalogModels,
  ...scheduledReportExecutionModels,
  Host,
  HostSettings,
  HostSubscription,
  Role,
  Permission,
  RolePermission,
  UserPermission,
  User,
  UserSettings,
  Inquiry,
  Attendance,
  GpsHistory,
  Visit,
  CustomerUserAssignment,
  Order,
  OrderProduct,
  Payment,
  Feedback,
  Image,
  Customer,
  CustomerMedia,
  CustomerType,
  CustomerAttribute,
  UserRefreshToken,
  UserRefreshTokenHistory,
  AdminSwitchSession,
  AdminHostSwitchAudit,
  AdminSwitchHandoff,
  Designation,
  Product,
  ProductCategory,
  ProductBrand,
  ProductAttribute,
  ProductMedia,
  UOM,
  sequelize,
  Sequelize,
  UserOTP,
  UserDevice,
  UserDeviceHealth,
  UserOTPDeliveries,
  UserPushNotifications,
  UserDailySummary,
  VisitSummary,
  ApiLog,
  ActivityLog,
  UserLastLocation,
  LeaveYear,
  LeaveType,
  LeavePolicy,
  LeavePolicyRule,
  LeavePolicyAssignment,
  LeaveRequest,
  LeaveRequestApproval,
  LeaveRequestDay,
  LeaveBalance,
  LeaveBalanceTransaction,
  Holiday,
  HolidayCalendar,
  connectionManager,
  AttendanceSite,
  UserAttendanceSite,
  SubscriptionCycle,
  Task,
  TaskSettings,
  TaskCategory,
  TaskTag,
  TaskTagMapping,
  Team,
  TeamMember,
  TeamAssignmentRule,
  EmployeeTarget,
  EmployeeTargetAssignment,
  EmployeeTargetRevision,
  TaskLogs,
  TaskComments,
  TaskAttachments,
  AppRelease,
  AppUpgradePolicy,
  HostFeatures,
  VisitPlan,
  VisitPlanHistory,
  VisitPlanRescheduleOperation,
  BeatPlan,
  BeatPlanSchedule,
  BeatPlanCustomer,
  BeatPlanArea,
  BeatPlanOccurrence,
  BeatPlanScheduleRevision,
  Area,
  AreaPolygon,
  OrderShareTemplate,
};

// Setup associations
Object.keys(db).forEach((modelName) => {
  if (db[modelName].associate) {
    db[modelName].associate(db);
  }
});

/**
 * Initialize database connection with health monitoring
 * Call this from server.ts startup
 */
export async function initializeDatabase(): Promise<void> {
  try {
    validateRequiredEnv();
    await connectionManager.initialize();
    logger.info('Database initialized successfully');
  } catch (error: any) {
    logger.error('Failed to initialize database', {
      error: error.message,
      stack: error.stack,
    });
    throw error;
  }
}

/**
 * Get database health status
 */
export function getDatabaseStatus() {
  return connectionManager.getStatus();
}

/**
 * Get database metrics
 */
export function getDatabaseMetrics(): ConnectionMetrics {
  return connectionManager.getMetrics();
}

/**
 * Perform health check
 */
export async function performHealthCheck(): Promise<HealthCheckResult> {
  return connectionManager.healthCheck();
}

export {
  sequelize,
  Sequelize,
  Host,
  HostSettings,
  HostSubscription,
  Role,
  Permission,
  RolePermission,
  UserPermission,
  User,
  UserSettings,
  Inquiry,
  Attendance,
  GpsHistory,
  Visit,
  Order,
  OrderProduct,
  Payment,
  Feedback,
  Image,
  Customer,
  CustomerMedia,
  CustomerAttribute,
  CustomerType,
  CustomerUserAssignment,
  UserLastLocation,
  UserRefreshToken,
  UserRefreshTokenHistory,
  AdminSwitchSession,
  AdminHostSwitchAudit,
  AdminSwitchHandoff,
  Designation,
  Product,
  ProductCategory,
  ProductBrand,
  ProductAttribute,
  ProductMedia,
  UOM,
  UserOTP,
  UserDevice,
  UserDeviceHealth,
  connectionManager,
  UserOTPDeliveries,
  UserPushNotifications,
  UserDailySummary,
  VisitSummary,
  ApiLog,
  ActivityLog,
  LeaveYear,
  LeaveType,
  LeavePolicy,
  LeavePolicyRule,
  LeavePolicyAssignment,
  LeaveRequest,
  LeaveRequestApproval,
  LeaveRequestDay,
  LeaveBalance,
  LeaveBalanceTransaction,
  Holiday,
  HolidayCalendar,
  AttendanceSite,
  UserAttendanceSite,
  SubscriptionCycle,
  Task,
  TaskSettings,
  TaskCategory,
  TaskTag,
  TaskTagMapping,
  Team,
  TeamMember,
  TeamAssignmentRule,
  EmployeeTarget,
  EmployeeTargetAssignment,
  EmployeeTargetRevision,
  TaskLogs,
  TaskComments,
  TaskAttachments,
  AppRelease,
  AppUpgradePolicy,
  HostFeatures,
  VisitPlan,
  VisitPlanHistory,
  VisitPlanRescheduleOperation,
  BeatPlan,
  BeatPlanSchedule,
  BeatPlanCustomer,
  BeatPlanArea,
  BeatPlanOccurrence,
  BeatPlanScheduleRevision,
  Area,
  AreaPolygon,
  OrderShareTemplate,
};

export default db;
