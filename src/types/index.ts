import { Request } from 'express';

// Extend Express Request to include user
export interface AuthRequest extends Request {
  user?: {
    id: number;
    email: string;
    name: string;
  };
  body: any;
}

// Sync record with localId
export interface SyncRecord {
  localId?: string;
  [key: string]: any;
}

// Sync response structure
export interface SyncResponse {
  success: Array<{
    localId: string;
    serverId: number;
  }>;
  updated: Array<{
    localId: string;
    serverId: number;
  }>;
  failed: Array<{
    localId: string;
    error: string;
  }>;
}

// Pagination params
export interface PaginationParams {
  page?: number;
  limit?: number;
}

// Attendance attributes
export interface AttendanceAttributes {
  id?: number;
  userId: number;
  localId?: string;
  checkInTime: number;
  checkOutTime?: number;
  checkInLat?: number;
  checkInLng?: number;
  checkOutLat?: number;
  checkOutLng?: number;
  workingHours?: number;
  status: 'checked_in' | 'checked_out';
  notes?: string;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
}

// GPS History attributes
export interface GpsHistoryAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
  speed?: number;
  provider?: string;
  batteryPercentage?: number;
  isCharging?: number;
  createdAt?: number;
  updatedAt?: number | null;
  syncedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// User Last Location attributes
export interface UserLastLocationAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
  speed?: number;
  provider?: string;
  batteryPercentage?: number;
  isCharging?: number;
  locationTime: number;
}

export interface GpsHistoryAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  latitude: number;
  longitude: number;
  accuracy?: number;
  altitude?: number;
  speed?: number;
  provider?: string;
  batteryPercentage?: number;
  isCharging?: number;
  createdAt?: number;
  updatedAt?: number | null;
  syncedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Visit attributes
export interface VisitAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  beatPlanId?: number | null;
  visitPlanId?: number | null;
  customerName: string;
  customerCode?: string;
  customerId?: number;
  contactPerson?: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  customerType?: string;
  checkInLatitude?: number;
  checkInLongitude?: number;
  checkInLocationAccuracy?: number;
  checkInLocationAltitude?: number;
  checkInLocationSpeed?: number;
  checkInLocationProvider?: string;
  checkInAddress?: string;
  checkInBatteryPercentage?: number;
  isChargingOnCheckIn?: number;
  checkOutLatitude?: number;
  checkOutLongitude?: number;
  checkOutLocationAccuracy?: number;
  checkOutLocationAltitude?: number;
  checkOutLocationSpeed?: number;
  checkOutLocationProvider?: string;
  checkOutBatteryPercentage?: number;
  checkOutAddress?: string;
  isChargingOnCheckOut?: number;
  purpose?: string;
  remarks?: string;
  checkInTime: number;
  checkOutTime?: number;
  visitDuration?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Order attributes
export interface OrderAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  orderNumber?: string;
  isRevised?: number;
  revisedOrderId?: number | null;
  visitId?: number;
  customerId?: number;
  totalAmount: number;
  taxAmount?: number;
  totalDiscount?: number;
  totalUniqueProducts?: number;
  totalQuantity?: number;
  orderTime: number;
  remarks?: string;
  latitude?: number;
  longitude?: number;
  locationAccuracy?: number;
  locationAltitude?: number;
  locationSpeed?: number;
  locationProvider?: string;
  address?: string;
  batteryPercentage?: number;
  isCharging?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Order Product attributes
export interface OrderProductAttributes {
  id?: number;
  orderId: number;
  userId: number;
  hostId: number;
  localId?: string;
  visitId?: number;
  customerId?: number;
  productId?: number;
  productName: string;
  productCode?: string;
  description?: string;
  quantity: number;
  mrp?: number;
  originalSellingPrice?: number;
  priceModified?: number;
  discountPercentage?: number;
  discountAmount?: number;
  taxAmount?: number;
  totalAmount?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Product attributes
export interface ProductAttributes {
  id?: number;
  hostId: number;
  productCode?: string;
  productName: string;
  shortName?: string;
  remarks?: string;
  categoryId?: number;
  brandId?: number;
  uomId?: number;
  sku?: string;
  barcode?: string;
  hsnCode?: string;
  purchasePrice?: number | null;
  sellingPrice?: number;
  lastSellingPrice?: number | null;
  mrp?: number;
  taxPercentage?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
}

// Payment attributes
export interface PaymentAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  visitId?: number;
  amount: number;
  paymentMode: string;
  paymentDate: number;
  remarks?: string;
  chequeNumber?: string;
  transactionId?: string;
  paymentProofImageUrl?: string;
  paymentCaptureTime?: number;
  latitude?: number;
  longitude?: number;
  locationAccuracy?: number;
  locationAltitude?: number;
  locationSpeed?: number;
  locationProvider?: string;
  address?: string;
  batteryPercentage?: number;
  isChargingOnPayment?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Feedback attributes
export interface FeedbackAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  visitId?: number;
  message: string;
  mediaUrl?: string;
  mediaType?: string;
  feedbackTime: number;
  latitude?: number;
  longitude?: number;
  locationAccuracy?: number;
  locationAltitude?: number;
  locationSpeed?: number;
  locationProvider?: string;
  address?: string;
  batteryPercentage?: number;
  isChargingOnFeedback?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Image attributes
export interface ImageAttributes {
  id?: number;
  hostId: number;
  userId: number;
  localId?: string;
  visitId?: number;
  caption: string;
  mediaUrl?: string;
  mediaType?: string;
  capturedAt: number;
  latitude?: number;
  longitude?: number;
  locationAccuracy?: number;
  locationAltitude?: number;
  locationSpeed?: number;
  locationProvider?: string;
  address?: string;
  batteryPercentage?: number;
  isCharging?: number;
  syncedAt?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// User attributes
export interface UserAttributes {
  id?: number;
  hostId: number;
  roleId: number;
  employeeId?: string;
  mobile: string;
  email: string;
  password: string;
  name?: string;
  reportingManagerId?: number;
  lastLoginAt?: number;
  profileImageUrl?: string;
  joiningDate?: number;
  accountStatus?: 'ACTIVE' | 'INACTIVE';
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Inquiry attributes
export interface InquiryAttributes {
  id?: number;
  name: string;
  email: string;
  mobile: string;
  subject?: string;
  message: string;
  source?: string;
  ipAddress?: string;
  userAgent?: string;
  superAdminNotes?: string;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// Sync All Data interface
export interface SyncAllData {
  attendance?: SyncRecord[];
  gpsHistory?: SyncRecord[];
  visits?: SyncRecord[];
  orders?: SyncRecord[];
  payments?: SyncRecord[];
  feedback?: SyncRecord[];
  images?: SyncRecord[];
}

// API Response
export interface ApiResponse<T = any> {
  success: boolean;
  message: string;
  data?: T;
  error?: string;
}

// JWT Payload
export interface JwtPayload {
  userId: number;
  email: string;
}

// Environment variables
export interface EnvironmentVariables {
  NODE_ENV: string;
  PORT: string;
  DB_HOST: string;
  DB_USER: string;
  DB_PASSWORD: string;
  DB_NAME: string;
  JWT_SECRET: string;
  JWT_EXPIRES_IN: string;
  EMAIL_HOST: string;
  EMAIL_PORT: string;
  EMAIL_USER: string;
  EMAIL_PASSWORD: string;
  EMAIL_FROM: string;
}

export interface ProductCategoryAttributes {
  id?: number;
  hostId: number;
  categoryName: string;
  remarks?: string;
  parentCategoryId?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface UOMAttributes {
  id?: number;
  hostId: number;
  uomCode: string;
  uomName: string;
  remarks?: string;
  parentCategoryId?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface ProductAttributeAttributes {
  id?: number;
  hostId: number;
  productId: number;
  attributeGroup: string;
  attributeName: string;
  attributeValue: string;
  attributeType: 'TEXT' | 'NUMBER' | 'DECIMAL' | 'DATE' | 'BOOLEAN' | 'JSON';
  attributeUomId?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface ProductBrandAttributes {
  id?: number;
  hostId: number;
  brandName: string;
  remarks?: string;
  parentCategoryId?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface ProductMediaAttributes {
  id?: number;
  hostId: number;
  productId: number;
  mediaUrl: string;
  mediaType:
    'IMAGE' | 'VIDEO' | 'PDF' | 'DOCUMENT' | 'BROCHURE' | 'CERTIFICATE' | 'LABEL' | 'MANUAL';
  thumbnailUrl?: string;
  publicId?: string;
  fileName?: string;
  fileSizeInBytes?: number;
  mimeType?: string;
  isPrimary?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface DesignationAttributes {
  id?: number;
  hostId: number;
  name: string;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface RoleAttributes {
  id?: number;
  hostId: number;
  roleCode: string;
  roleName: string;
  remarks?: string;
  isSystemRole?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface PermissionAttributes {
  id?: number;
  permissionCode: string;
  permissionName: string;
  moduleName: string;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface RolePermissionAttributes {
  id?: number;
  hostId: number;
  roleId: number;
  permissionId: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface UserPermissionAttributes {
  id?: number;
  hostId: number;
  userId: number;
  permissionId: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface HostAttributes {
  id?: number;
  subDomain: string;
  companyName: string;
  companyLogoUrl?: string;
  websiteUrl?: string;
  contactPerson?: string;
  callingCode?: string;
  mobile?: string;
  email?: string;
  addressLine1?: string;
  addressLine2?: string;
  landmark?: string;
  city?: string;
  stateName?: string;
  stateIsoCode?: string;
  district?: string;
  pinCode?: string;
  countryName?: string;
  countryIsoCode?: string;
  latitude?: number;
  longitude?: number;
  gstNumber?: string;
  panNumber?: string;
  isActive?: number;
  lastLoginAt?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface CustomerTypeAttributes {
  id?: number;
  hostId: number;
  customerTypeName: string;
  sortOrder: number;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface CustomerAttributes {
  id?: number;
  localId?: number;
  hostId: number;
  parentCustomerId?: number;
  customerCode?: string;
  customerName: string;
  customerTypeId?: number;
  areaId?: number | null;
  otherAreaName?: string | null;
  distanceMeters?: number | null;
  contactPerson?: string;
  mobile?: string;
  alternateMobile?: string;
  email?: string;
  gstNumber?: string;
  panNumber?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  stateName?: string;
  stateIsoCode?: string;
  postalCode?: string;
  countryName?: string;
  countryIsoCode?: string;
  latitude?: number;
  longitude?: number;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  createdByUserType?: 'ADMIN' | 'USER' | 'SYSTEM';
  createdByUserId?: number;
  approvalStatus?: 'PENDING' | 'APPROVED' | 'REJECTED';
  approvalByUserId?: number;
  approvalReason?: string;
  approvalAt?: number;

  updatedAt?: number;
  deletedAt?: number | null;
}

export interface CustomerAttributeAttributes {
  id?: number;
  hostId: number;
  customerId: number;
  attributeGroup: string;
  attributeName: string;
  attributeValue: string;
  attributeType: 'TEXT' | 'NUMBER' | 'DECIMAL' | 'DATE' | 'BOOLEAN' | 'JSON';
  attributeUomId?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface CustomerMediaAttributes {
  id?: number;
  hostId: number;
  customerId: number;
  mediaUrl: string;
  mediaType:
    'IMAGE' | 'VIDEO' | 'PDF' | 'DOCUMENT' | 'BROCHURE' | 'CERTIFICATE' | 'LABEL' | 'MANUAL';
  thumbnailUrl?: string;
  publicId?: string;
  fileName?: string;
  fileSizeInBytes?: number;
  mimeType?: string;
  isPrimary?: number;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface SubscriptionPlanAttributes {
  id?: number;
  planName: string;
  planCode: string;
  description?: string;
  price: number;
  durationInDays: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface SubscriptionCycleAttributes {
  id?: number;
  cycleCode: string;
  cycleName: string;
  validityInMonths: number;
  perUserMonthlyPrice: number;
  perUserSetupPrice: number;
  minimumUsers: number;
  isPopular: number;
  remarks?: string;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface FeatureAttributes {
  id?: number;
  featureCode: string;
  featureName: string;
  remarks?: string;
  sortOrder?: number;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface SubscriptionCycleFeaturesAttributes {
  id?: number;
  subscriptionCycleId: number;
  featureId: number;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface HostSubscriptionAttributes {
  id?: number;
  hostId: number;
  subscriptionCycleId: number;
  licensedUserCount: number;
  validityInMonths: number;
  perUserMonthlyPrice: number;
  perUserSetupPrice: number;
  discountType?: 'PERCENTAGE' | 'FIXED';
  discountValue?: number;
  grossAmount: number;
  discountAmount: number;
  netAmount: number;
  planStartDate: number;
  planEndDate: number;
  paymentStatus: 'FREE' | 'PENDING' | 'PAID';
  paymentReference?: string;
  isTrial?: number;
  remarks?: string;
  isEnabled?: number;
  isDeleted?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
}

export interface HostSettingsAttributes {
  id?: number;
  hostId: number;
  settingName: string;
  settingValue: string;
  remarks?: string;
  isEnabled?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
  isDeleted?: number;
}

export interface UserSettingsAttributes {
  id?: number;
  userId: number;
  settingName: string;
  settingValue: string;
  remarks?: string;
  isEnabled?: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
  isDeleted?: number;
}

// Visit summary attributes
export interface VisitSummaryAttributes {
  id?: number;
  hostId: number;
  userId: number;
  visitId: number;
  totalOrders?: number;
  orderAmount?: number;
  totalUniqueProducts?: number;
  totalQuantity?: number;
  totalPayments?: number;
  paymentAmount?: number;
  totalFeedbacks?: number;
  totalImages?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

// User daily summary attributes
export interface UserDailySummaryAttributes {
  id?: number;
  hostId: number;
  userId: number;
  reportDate: number;
  attendanceStatus: string;
  workingMinutes: number;
  travelDistance: number;
  attendanceTime: number;
  dayoverTime?: number;
  totalVisits: number;
  totalOrders?: number;
  orderAmount?: number;
  totalUniqueProducts?: number;
  totalQuantity?: number;
  totalPayments?: number;
  paymentAmount?: number;
  totalFeedbacks?: number;
  totalImages?: number;
  totalCustomersCreated?: number;
  createdAt?: number;
  updatedAt?: number;
  isDeleted?: number;
  deletedAt?: number | null;
}

export interface AttendanceSiteAttributes {
  id: number;
  hostId: number;
  siteName: string;
  latitude?: number;
  longitude?: number;
  radiusMeters?: number;
  isEnabled: number;
  createdAt: number;
  createdByUserId?: number | null;
  updatedAt?: number;
  deletedAt?: number | null;
  isDeleted: number;
}

export interface UserAttendanceSiteAttributes {
  id: number;
  userId: number;
  attendanceSiteId: number;
  isEnabled: number;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number | null;
  isDeleted: number;
}

export interface CustomerUserAssignmentAttributes {
  id?: number;
  hostId: number;
  customerId: number;
  userId: number;
  createdAt?: number;
  updatedAt?: number;
  deletedAt?: number | null;
  isDeleted?: number;
}
