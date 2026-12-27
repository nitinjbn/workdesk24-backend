import { Response, NextFunction } from 'express';
import { z } from 'zod';
import customerService from '../services/customer.service';
import { ApiResponse } from '../../../shared/types/base.types';
import { AuthRequest } from '../../../shared/types/auth.types';
import {
  getMediaResourceType,
  uploadBufferToMediaStorage,
} from '../../../shared/utils/media-storage.util';
import { createConfiguredError } from '../../../shared/utils/error.util';

const customerNamesRequestSchema = z
  .object({
    hostId: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]).optional(),
    page: z.number().int().positive().optional(),
    limit: z.number().int().min(1).max(100).optional(),
    filters: z.object({
      approvalStatus: z.union([
        z.enum(['PENDING', 'APPROVED', 'REJECTED']),
        z.array(z.enum(['PENDING', 'APPROVED', 'REJECTED'])),
      ]).optional(),
    }).optional(),
  })
  .refine(({ page, limit }) => (page === undefined) === (limit === undefined), {
    message: 'Provide both page and limit, or omit both.',
  })
  .refine(
    ({ page, limit }) =>
      page === undefined || limit === undefined || Number.isSafeInteger(page * limit),
    { message: 'Pagination range is too large.' }
  );

const bulkApprovalFilterSchema = z
  .object({
    id: z.number().int().positive().optional(),
    searchKey: z.string().trim().min(1).optional(),
    customerId: z.number().int().positive().optional(),
    customerCode: z.string().trim().min(1).optional(),
    customerName: z.string().trim().min(1).optional(),
    customerTypeId: z.number().int().positive().optional(),
    createdByUserType: z.enum(['ADMIN', 'USER']).optional(),
    createdByUserId: z.number().int().optional(),
    approvalStatus: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'ALL']).optional(),
    approvalAt: z
      .object({
        from: z.number().int().nonnegative().optional(),
        to: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .refine((filter) => Object.keys(filter).length > 0, {
    message: 'At least one customer filter is required.',
  });

const bulkApprovalRequestSchema = z.object({
  hostId: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]),
  filter: bulkApprovalFilterSchema,
  approvalStatus: z.enum(['APPROVED', 'REJECTED']),
  approvalReason: z.string().trim().min(1).optional(),
});

const customerMobileRequestSchema = z.object({
  hostId: z.union([
    z.number({ error: 'hostId must be a positive integer.' })
      .int({ error: 'hostId must be a positive integer.' })
      .positive({ error: 'hostId must be a positive integer.' }),
    z.string({ error: 'hostId must be a positive integer.' })
      .regex(/^[1-9]\d*$/, { error: 'hostId must be a positive integer.' }),
  ], {
    error: (issue) => issue.input == null
      ? 'hostId is required.'
      : 'hostId must be a positive integer.',
  }),
  mobile: z.string({
    error: (issue) => issue.input == null
      ? 'Mobile number is required.'
      : 'Mobile number must be a string.',
  }).max(20, { error: 'Mobile number must not exceed 20 characters.' })
    .refine((value) => value.trim().length > 0, {
      message: 'Mobile number is required.',
    }),
}, { error: 'Request body must be an object.' });

export class CustomerController {
  async getCustomerTypes(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    const { hostId, filter, page, limit, sorting } = req.body;
    try {
      const result = await customerService.getCustomerTypes(
        { hostId, filter, page, limit, sorting },
        { hostId: req.user!.hostId }
      );
      res.json({
        success: true,
        message: 'Customer types retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getCustomers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    const { hostId, filter, page, limit, sorting, download } = req.body;
    try {
      const result = await customerService.getCustomers(
        { hostId, filter, page, limit, sorting, download },
        { hostId: req.user!.hostId }
      );
      res.json({
        success: true,
        message: 'Customers retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async validateMobile(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }

      const parsed = customerMobileRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw createConfiguredError('VALIDATION_ERROR', parsed.error.issues[0]?.message);
      }
      if (String(parsed.data.hostId) !== String(req.user.hostId)) {
        throw createConfiguredError('ACCESS_DENIED', 'Invalid host scope.', 403, 'ACCESS_DENIED');
      }

      const match = await customerService.findMobileMatch({
        hostId: req.user.hostId,
        mobile: parsed.data.mobile,
        countryIsoCode: req.user.countryIsoCode,
      });

      if (match) {
        const error = createConfiguredError('DUPLICATE_MOBILE_NUMBER');
        res.status(error.statusCode).json({
          success: false,
          code: error.code,
          message: error.message,
          data: { exists: true, ...match },
        });
        return;
      }

      res.json({
        success: true,
        message: 'Mobile number is available.',
        data: { exists: false },
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getAllCustomers(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      if (!req.user) {
        throw createConfiguredError('ACCESS_DENIED', 'Unauthorized', 401, 'ACCESS_DENIED');
      }

      const parsed = customerNamesRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw createConfiguredError('VALIDATION_ERROR', parsed.error.issues[0]?.message);
      }

      const { hostId } = req.user;
      if (parsed.data.hostId !== undefined && String(parsed.data.hostId) !== String(hostId)) {
        throw createConfiguredError('ACCESS_DENIED', 'Invalid host scope.', 403, 'ACCESS_DENIED');
      }

      const { page, limit, filters } = parsed.data;
      const result = await customerService.getAllCustomers({ hostId, page, limit, filters });
      res.json({
        success: true,
        message: 'Customer names retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async getCustomerDetails(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    const { hostId, customerId } = req.body;
    try {
      const result = await customerService.getCustomerDetails(
        { hostId, customerId },
        { hostId: req.user!.hostId }
      );
      res.json({
        success: true,
        message: 'Customer details retrieved successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async createCustomer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    const {
      localId,
      hostId,
      customerCode,
      customerName,
      customerTypeId,
      areaId,
      contactPerson,
      email,
      mobile,
      alternateMobile,
      gstNumber,
      panNumber,
      addressLine1,
      addressLine2,
      city,
      stateName,
      stateIsoCode,
      postalCode,
      countryName,
      countryIsoCode,
      remarks,
      isEnabled,
      customerMedia = [],
      customerAttribute = [],
      assignedUserIds = [],
    } = req.body;
    try {
      const createdByUserId = Number(req.user?.id);
      if (!Number.isSafeInteger(createdByUserId) || createdByUserId <= 0) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }
      if (hostId != null && String(hostId) !== String(req.user!.hostId)) {
        throw createConfiguredError('ACCESS_DENIED', 'Invalid host scope.', 403, 'ACCESS_DENIED');
      }
      // Check duplicate customer by localId
      if (localId) {
        const existingCustomer = await customerService.getCustomerByLocalId(localId);
        if (existingCustomer) {
          throw createConfiguredError(
            'VALIDATION_ERROR',
            `Customer with localId ${localId} already exists`
          );
        }
      }

      const result = await customerService.createCustomer({
        localId,
        hostId,
        customerCode,
        customerName,
        customerTypeId,
        areaId,
        contactPerson,
        email,
        mobile,
        alternateMobile,
        gstNumber,
        panNumber,
        addressLine1,
        addressLine2,
        city,
        stateName,
        stateIsoCode,
        postalCode,
        countryName,
        countryIsoCode,
        remarks,
        isEnabled,
        customerMedia,
        customerAttribute,
        assignedUserIds,
        createdByUserId,
      });
      res.json({
        success: true,
        message: 'Customer created successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async updateCustomer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    const {
      hostId,
      customerId,
      customerCode,
      customerName,
      customerTypeId,
      areaId,
      contactPerson,
      email,
      mobile,
      alternateMobile,
      gstNumber,
      panNumber,
      addressLine1,
      addressLine2,
      city,
      stateName,
      stateIsoCode,
      postalCode,
      countryName,
      countryIsoCode,
      remarks,
      isEnabled,
      customerMedia = [],
      customerAttribute = [],
      assignedUserIds = [],
    } = req.body;
    try {
      if (hostId != null && String(hostId) !== String(req.user!.hostId)) {
        throw createConfiguredError('ACCESS_DENIED', 'Invalid host scope.', 403, 'ACCESS_DENIED');
      }
      const result = await customerService.updateCustomer({
        hostId,
        customerId,
        customerCode,
        customerName,
        customerTypeId,
        areaId,
        contactPerson,
        email,
        mobile,
        alternateMobile,
        gstNumber,
        panNumber,
        addressLine1,
        addressLine2,
        city,
        stateName,
        stateIsoCode,
        postalCode,
        countryName,
        countryIsoCode,
        remarks,
        isEnabled,
        customerMedia,
        customerAttribute,
        assignedUserIds,
      });
      res.json({
        success: true,
        message: 'Customer updated successfully',
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }

  async uploadMedia(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const hostId = req.authContext?.isSupportSession
        ? req.authContext.currentHostId!
        : req.body.hostId;
      const { customerId, mediaType, isPrimary, sortOrder, isEnabled } = req.body;
      const file = req.file as Express.Multer.File | undefined;

      if (!file) {
        res.status(400).json({
          success: false,
          message: 'Media file is required',
        } as ApiResponse);
        return;
      }

      const result = await uploadBufferToMediaStorage(file, `${hostId}/customers`);
      //console.log('####################### Media uploaded to Cloudinary:', result);

      const saveMedia = await customerService.saveCustomerMedia({
        hostId,
        customerId: customerId || 0,
        mediaUrl: result.url,
        mediaType: mediaType || getMediaResourceType(file.mimetype).toUpperCase(),
        publicId: result.fileId,
        fileName: file.originalname,
        fileSizeInBytes: file.size,
        mimeType: file.mimetype,
        isPrimary: isPrimary || 0,
        sortOrder: sortOrder || 0,
        isEnabled: isEnabled || 0,
      });
      //console.log('####################### Media saved to database:', saveMedia);

      res.json({
        success: true,
        message: 'Media uploaded successfully',
        data: {
          url: result.url,
          public_id: result.fileId,
          mediaId: saveMedia.id,
          isTemporary: Number(!saveMedia.isEnabled),
          isPrimary: saveMedia.isPrimary,
          fileName: saveMedia.fileName,
          fileSizeInBytes: saveMedia.fileSizeInBytes,
          mimeType: saveMedia.mimeType,
        },
      } as ApiResponse);
    } catch (error: any) {
      res.status(500).json({
        success: false,
        message: 'Error uploading media',
        error: error.message,
      } as ApiResponse);
    }
  }

  /*
  async createProduct(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.executeUserScopedReport(
      req,
      res,
      next,
      (payload, scope) => productService.createProduct(payload as any, scope),
      'Product created successfully'
    );
  }

  async updateProduct(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    await this.executeUserScopedReport(
      req,
      res,
      next,
      (payload, scope) => productService.updateProduct(payload as any, scope),
      'Product updated successfully'
    );
  }
  */

  async deleteMedia(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostId, mediaId } = req.body;
      const deleteResult = await customerService.deleteCustomerMedia({ hostId, mediaId });
      res.json({
        success: true,
        message: 'Media deleted successfully',
        data: deleteResult,
      } as ApiResponse);
    } catch (error: any) {
      next(error);
    }
  }

  async deleteCustomer(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostId, customerId } = req.body;
      const deleteResult = await customerService.deleteCustomer({ hostId, customerId });
      res.json({
        success: true,
        message: 'Customer deleted successfully',
        data: deleteResult,
      } as ApiResponse);
    } catch (error: any) {
      next(error);
    }
  }

  async addCustomerType(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const createdByUserId = Number(req.user?.id);
      if (!Number.isSafeInteger(createdByUserId) || createdByUserId <= 0) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }
      const { hostId, customerType } = req.body;

      if (!hostId || !customerType) {
        res.status(400).json({
          success: false,
          message: 'hostId and customerType are required',
        } as ApiResponse);
        return;
      }

      const result = await customerService.addCustomerType({
        hostId,
        customerType,
        createdByUserId,
      });

      res.json({
        success: true,
        message: 'Customer type added successfully',
        data: {
          customerTypeId: result.id,
        },
      } as ApiResponse);
    } catch (error: any) {
      next(error);
    }
  }

  async updateCustomerType(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostId, customerTypeId, customerType } = req.body;

      if (!hostId || !customerTypeId || !customerType) {
        res.status(400).json({
          success: false,
          message: 'hostId, customerTypeId, and customerType are required',
        } as ApiResponse);
        return;
      }

      const result = await customerService.updateCustomerType({
        hostId,
        customerTypeId,
        customerType,
      });

      res.json({
        success: true,
        message: 'Customer type updated successfully',
        data: {
          customerTypeId: result.customerTypeId,
        },
      } as ApiResponse);
    } catch (error: any) {
      next(error);
    }
  }

  async updateApprovalStatus(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
    try {
      const { hostId, customerId, approvalStatus, approvalReason } = req.body;
      const approvalByUserId = req.user?.id;

      if (!hostId || !customerId || !approvalStatus) {
        res.status(400).json({
          success: false,
          message: 'hostId, customerId, and approvalStatus are required',
        } as ApiResponse);
        return;
      }

      // Get the existing customer details to check if already approved or not
      const existingCustomer = await customerService.getCustomerById({
        hostId,
        customerId,
      });
      if (!existingCustomer || !existingCustomer.data) {
        res.status(404).json({
          success: false,
          message: 'Customer not found',
        } as ApiResponse);
        return;
      }

      if (existingCustomer.data.approvalStatus !== 'PENDING') {
        res.status(400).json({
          success: false,
          message: 'Customer approval is already processed.',
        } as ApiResponse);
        return;
      }

      const result = await customerService.updateApprovalStatus({
        hostId,
        customerId,
        approvalStatus,
        approvalReason,
        approvalByUserId,
      });

      res.json({
        success: true,
        message: 'Approval status updated successfully',
        data: {},
      } as ApiResponse);
    } catch (error: any) {
      next(error);
    }
  }

  async updateBulkApprovalStatus(
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      if (!req.user) {
        throw createConfiguredError('AUTH_REQUIRED', 'Authentication required', 401, 'AUTH_REQUIRED');
      }

      const parsed = bulkApprovalRequestSchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        throw createConfiguredError('VALIDATION_ERROR', parsed.error.issues[0]?.message);
      }

      if (parsed.data.approvalStatus === 'REJECTED' && !parsed.data.approvalReason) {
        throw createConfiguredError(
          'VALIDATION_ERROR',
          'approvalReason is required when rejecting customers.'
        );
      }

      const hostId = Number(parsed.data.hostId);
      if (hostId !== Number(req.user.hostId)) {
        throw createConfiguredError('ACCESS_DENIED', 'Invalid host scope.', 403, 'ACCESS_DENIED');
      }

      const result = await customerService.updateBulkApprovalStatus({
        hostId,
        filter: parsed.data.filter,
        approvalStatus: parsed.data.approvalStatus,
        approvalReason: parsed.data.approvalReason,
        approvalByUserId: req.user.id,
      });

      res.json({
        success: true,
        message: `${result.updatedCount} customer(s) approval status updated successfully`,
        data: result,
      } as ApiResponse);
    } catch (error) {
      next(error);
    }
  }
}

export default new CustomerController();
