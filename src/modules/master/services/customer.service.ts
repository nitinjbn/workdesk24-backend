import customerRepository, { CustomerCreateUniqueError } from '../repositories/customer.repository';
import { Transaction } from 'sequelize';
import { isSupportedCountry } from 'libphonenumber-js/max';
import {
  GetProductsPayload,
  GetProductDetailsByIdPayload,
  ReportResponse,
  ProductDetailsResponse,
  CommonReportSorting,
  CommonReportSortBy,
  ReportScope,
  GetProductsReportResponse,
  ProductMediaResponse,
  ProductAttributesResponse,
  SaveProductMediaPayload,
  SaveCustomerMediaPayload,
  CustomerNameListItem,
  GetAllCustomersPayload,
  UpdateBulkCustomerApprovalPayload,
} from '../types/master.types';
import { Product } from '../../../models/schemas';
import baseReportHelper from '../helpers/base-report.helper';
import { createConfiguredError } from '../../../shared/utils/error.util';
import { getHostDateTimeSettings } from '../../../shared/utils/host-settings.util';
import { formatDateTimeFieldsBySettings } from '../../../shared/utils/date-time-format.util';
import { CONFIG } from '../../../config/constants';
import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import { deleteMediaFromStorage } from '../../../shared/utils/media-storage.util';
import areaService from '../../area-management/services/area.service';
import { PhoneUtil, PhoneValidationResult } from '../../../shared/utils/phone.util';

type ProductInstance = typeof Product.prototype;

export class CustomerService {
  async findMobileMatch(payload: {
    hostId: number;
    mobile: string;
    countryIsoCode?: string | null;
  }): Promise<{ customer: unknown } | null> {
    const countryIsoCode = payload.countryIsoCode?.trim().toUpperCase() || 'IN';
    if (!isSupportedCountry(countryIsoCode)) {
      throw createConfiguredError('VALIDATION_ERROR', 'User countryIsoCode is not supported.');
    }

    let validation: PhoneValidationResult;
    try {
      validation = PhoneUtil.validate(payload.mobile, countryIsoCode);
    } catch (error) {
      if (error instanceof Error && error.message === 'Only mobile numbers are allowed.') {
        throw createConfiguredError('VALIDATION_ERROR', error.message);
      }
      throw error;
    }
    if (!validation.success) {
      throw createConfiguredError('VALIDATION_ERROR', validation.message);
    }
    if (validation.country !== countryIsoCode) {
      throw createConfiguredError('VALIDATION_ERROR', 'Mobile number does not match the user country.');
    }
    let mobiles = [payload.mobile];
    if (countryIsoCode === 'IN') {
      if (!validation.e164 || !validation.nationalNumber || !validation.national) {
        throw createConfiguredError('VALIDATION_ERROR', 'Unable to normalize mobile number.');
      }
      mobiles = [...new Set([
        payload.mobile,
        payload.mobile.trim(),
        validation.e164,
        validation.nationalNumber,
        validation.national.replace(/\D/g, ''),
      ])];
    }
    const { hostId } = payload;
    const match = await customerRepository.findCustomerByMobile({ hostId, mobiles });
    if (!match) return null;

    return this.getCustomerDetails({ hostId, customerId: match.id }, { hostId });
  }

  async lockCustomerForAssignment(hostId: number, customerId: number, transaction: Transaction): Promise<void> {
    const customer = await customerRepository.lockCustomerForAssignment(hostId, customerId, transaction);
    if (!customer) {
      throw createConfiguredError('NOT_FOUND', 'Customer not found', 404);
    }
  }

  async assignUserIfCustomerRestricted(
    hostId: number,
    customerId: number,
    userId: number,
    transaction: Transaction,
    authorizeAssignment?: () => Promise<void>
  ): Promise<void> {
    await this.lockCustomerForAssignment(hostId, customerId, transaction);
    const assignments = await customerRepository.getCustomerUserAssignments(
      { hostId, customerId },
      transaction
    );
    if (assignments.length > 0 && !assignments.some((assignment) => Number(assignment.userId) === userId)) {
      await authorizeAssignment?.();
      await customerRepository.saveCustomerUserAssignments(
        { hostId, customerId, userIds: [userId], createdAt: DateTimeFormatUtil.getCurrentUnixTime() },
        transaction
      );
    }
  }

  resolveCustomerUserAssignmentChanges(
    existingUserIds: number[],
    incomingUserIds: number[]
  ): { toInsert: number[]; toDelete: number[] } {
    const normalizeUserIds = (value: number[] = []) =>
      Array.from(
        new Set(
          value
            .map((userId) => Number(userId))
            .filter((userId) => Number.isFinite(userId) && userId > 0)
        )
      );

    const normalizedExistingUserIds = normalizeUserIds(existingUserIds);
    const normalizedIncomingUserIds = normalizeUserIds(incomingUserIds);
    const existingUserIdSet = new Set(normalizedExistingUserIds);
    const incomingUserIdSet = new Set(normalizedIncomingUserIds);

    return {
      toInsert: normalizedIncomingUserIds.filter((userId) => !existingUserIdSet.has(userId)),
      toDelete: normalizedExistingUserIds.filter((userId) => !incomingUserIdSet.has(userId)),
    };
  }

  async getCustomerTypes(
    payload: {
      hostId: number;
      filter?: Record<string, unknown>;
      page?: number;
      limit?: number;
      sorting?: CommonReportSorting;
    },
    scope: ReportScope
  ): Promise<{ customerTypes: any[]; pagination?: any }> {
    const { hostId, filter, page, limit } = payload;
    const sorting = this.normalizeCommonSorting(payload);

    const report = await customerRepository.getCustomerTypes({
      hostId,
      page,
      limit,
      filter,
      sortBy: sorting?.sortBy,
      sortOrder: sorting?.sortOrder,
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) =>
      item && typeof item.toJSON === 'function' ? item.toJSON() : item
    );

    return {
      customerTypes: formatDateTimeFieldsBySettings(plainData, dateTimeSettings),
      pagination: report.pagination,
    };
  }

  async getCustomers(
    payload: {
      hostId: number;
      filter?: Record<string, unknown>;
      page?: number;
      limit?: number;
      sorting?: CommonReportSorting;
      download?: boolean;
    },
    scope: ReportScope
  ): Promise<{ customers: any[]; pagination?: any }> {
    const { hostId, filter, page, limit, download } = payload;
    const sorting = this.normalizeCommonSorting(payload);

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const report = await customerRepository.getCustomers({
      hostId,
      page,
      limit,
      filter: filter?.createdAt == null
        ? filter
        : {
          ...filter,
          createdAt: DateTimeFormatUtil.getUnixDateFilterRange(
            filter.createdAt,
            dateTimeSettings.timeZone,
            'createdAt'
          ),
        },
      download,
      sortBy: sorting?.sortBy,
      sortOrder: sorting?.sortOrder,
    });

    const plainData = report.data.map((item: any) =>
      item && typeof item.toJSON === 'function' ? item.toJSON() : item
    );

    return {
      customers: formatDateTimeFieldsBySettings(plainData, dateTimeSettings),
      ...(download === true ? {} : { pagination: report.pagination }),
    };
  }

  async getAllCustomers(
    payload: GetAllCustomersPayload
  ): Promise<ReportResponse<CustomerNameListItem, 'customers'>> {
    return customerRepository.getAllCustomers(payload);
  }

  async getCustomerDetails(
    payload: { hostId: number; customerId: number },
    scope: ReportScope
  ): Promise<any> {
    let { hostId, customerId } = payload;

    const customerDetails = await customerRepository.getCustomerById({
      hostId,
      customerId,
    });
    if (
      !customerDetails ||
      !Object(customerDetails.data) ||
      Object.keys(customerDetails.data).length === 0
    ) {
      throw createConfiguredError('CUSTOMER_NOT_FOUND', 'Customer not found.');
    }

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData =
      customerDetails?.data && typeof customerDetails.data.toJSON === 'function'
        ? customerDetails.data.toJSON()
        : customerDetails?.data;
    return {
      customer: formatDateTimeFieldsBySettings(plainData as any, dateTimeSettings),
    };
  }

  /*
  async getBrands(
    payload: { hostId: number, filter?: Record<string, unknown>, page?: number, limit?: number, sorting?: CommonReportSorting },
    scope: ReportScope
  ): Promise<{ brands: any[], pagination?: any }> {
    
    const { hostId, filter, page, limit } = payload;
    const sorting = this.normalizeCommonSorting(payload);

    const report = await productRepository.getBrands({
      hostId,
      page,
      limit,
      filter,
      sortBy: sorting?.sortBy,
      sortOrder: sorting?.sortOrder,
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) =>
      item && typeof item.toJSON === 'function' ? item.toJSON() : item
    );

    return {
      brands: formatDateTimeFieldsBySettings(plainData, dateTimeSettings),
      pagination: report.pagination,
    };
  }

  async getUOM(
    payload: { hostId: number, filter?: Record<string, unknown>, page?: number, limit?: number, sorting?: CommonReportSorting },
    scope: ReportScope
  ): Promise<{ uom: any[], pagination?: any }> {
    
    const { hostId, filter, page, limit } = payload;
    const sorting = this.normalizeCommonSorting(payload);

    const report = await productRepository.getUOM({
      hostId,
      page,
      limit,
      filter,
      sortBy: sorting?.sortBy,
      sortOrder: sorting?.sortOrder,
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) =>
      item && typeof item.toJSON === 'function' ? item.toJSON() : item
    );

    return {
      uom: formatDateTimeFieldsBySettings(plainData, dateTimeSettings),
      pagination: report.pagination,
    };
  }

  async getProducts(
    payload: GetProductsPayload,
    scope: ReportScope
  ): Promise<GetProductsReportResponse<ProductInstance>> {
    const { page, limit } = baseReportHelper.normalizePagination(payload);
    //const filter = this.normalizeProductFilter(payload);
    //const hostId = this.resolveRequiredHostId(payload.hostId, scope.hostId);
    //const userId = this.resolveEffectiveUserId(filter, scope);
    //const enforceActiveUsersOnly = userId === undefined;
    const sorting = this.normalizeCommonSorting(payload);
    //const { page, limit } = payload; // Commented because pagination is mandatory for this report and if not provided, it will default to page 1 and limit 10 in the repository.

    const { hostId, filter } = payload;
    const report = await productRepository.getProducts({
      hostId,
      page,
      limit,
      filter,
      sortBy: sorting.sortBy,
      sortOrder: sorting.sortOrder,
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = report.data.map((item: any) =>
      item && typeof item.toJSON === 'function' ? item.toJSON() : item
    );

    return {
      products: formatDateTimeFieldsBySettings(plainData, dateTimeSettings),
      pagination: report.pagination,
    };
  }

  async getProductDetails(
    payload: { hostId: number, productId: number },
    scope: ReportScope
  ): Promise<ProductDetailsResponse<ProductInstance>> {
    let { hostId, productId } = payload;

    const productDetails = await productRepository.getProductById({
      hostId,
      productId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = productDetails?.data && typeof productDetails.data.toJSON === 'function' 
      ? productDetails.data.toJSON() 
      : productDetails?.data;
    return {
      product: formatDateTimeFieldsBySettings(plainData as any, dateTimeSettings),
    };
  }

  async getProductMedia(
    payload: { hostId: number, productId: number },
    scope: ReportScope
  ): Promise<ProductMediaResponse<ProductInstance>> {
    let { hostId, productId } = payload;

    const productMedia = await productRepository.getProductMedia({
      hostId,
      productId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = productMedia?.data && typeof productMedia.data.toJSON === 'function' 
      ? productMedia.data.toJSON() 
      : productMedia?.data;
    return {
      media: formatDateTimeFieldsBySettings(plainData as any, dateTimeSettings),
    };
  }

  async getProductAttributes(
    payload: { hostId: number, productId: number },
    scope: ReportScope
  ): Promise<ProductAttributesResponse<ProductInstance>> {
    let { hostId, productId } = payload;

    const productAttributes = await productRepository.getProductAttributes({
      hostId,
      productId
    });

    const dateTimeSettings = await getHostDateTimeSettings(hostId);
    const plainData = productAttributes?.data && typeof productAttributes.data.toJSON === 'function' 
      ? productAttributes.data.toJSON() 
      : productAttributes?.data;
    return {
      attributes: formatDateTimeFieldsBySettings(plainData as any, dateTimeSettings),
    };
  }
  */

  private normalizeCommonSorting(payload: GetProductsPayload): {
    sortBy: string;
    sortOrder: 'ASC' | 'DESC';
  } {
    const requestedSortBy = payload.sort?.by || payload.sortBy;
    const requestedSortOrder = payload.sort?.order || payload.sortOrder;

    return {
      sortBy: requestedSortBy,
      sortOrder: requestedSortOrder as 'ASC' | 'DESC',
    };

    // const allowedSortBy: CommonReportSortBy[] = [
    //   'createdAt',
    //   'batteryPercentage',
    //   'speed',
    //   'userName',
    // ];

    // const sortBy = allowedSortBy.includes(requestedSortBy as any)
    //   ? (requestedSortBy as CommonReportSortBy)
    //   : 'createdAt';

    // return {
    //   sortBy,
    //   sortOrder: baseReportHelper.normalizeSortDirection(requestedSortOrder),
    // };
  }

  async saveCustomerMedia(payload: SaveCustomerMediaPayload): Promise<any> {
    //console.log('############################# saveCustomerMedia payload:', payload);
    const {
      hostId,
      customerId,
      mediaUrl,
      mediaType,
      publicId,
      fileName,
      fileSizeInBytes,
      mimeType,
      isPrimary,
      sortOrder,
      isEnabled,
    } = payload;
    const result = await customerRepository.saveCustomerMedia({
      hostId,
      customerId,
      mediaUrl,
      mediaType,
      publicId,
      fileName,
      fileSizeInBytes,
      mimeType,
      isPrimary,
      sortOrder,
      isEnabled,
      createdAt: DateTimeFormatUtil.getCurrentUnixTime(),
    });

    return result;
  }

  private validateCustomer(payload: any): void {
    const requiredFields = ['hostId', 'customerName'];
    for (const field of requiredFields) {
      if (!payload[field]) {
        throw createConfiguredError('VALIDATION_ERROR', `Missing required field: ${field}`);
      }
    }
  }

  private async validateArea(hostId: number, areaId: unknown): Promise<void> {
    if (areaId === undefined || areaId === null) return;
    if (typeof areaId !== 'number' || !Number.isSafeInteger(areaId) || areaId <= 0) {
      throw createConfiguredError('VALIDATION_ERROR', 'areaId must be a positive integer or null');
    }
    await areaService.assertCustomerArea(hostId, areaId);
  }

  async getCustomerByLocalId(localId: string): Promise<any> {
    return customerRepository.getCustomerByLocalId(localId);
  }

  async createAppCustomer(payload: any): Promise<any> {
    this.validateCustomer(payload);
    const localId = typeof payload.localId === 'string' && payload.localId.length > 0
      ? payload.localId
      : null;
    try {
      return await customerRepository.transaction((transaction) => this.createCustomer(payload, transaction));
    } catch (error) {
      if (error instanceof CustomerCreateUniqueError) {
        if (localId !== null) {
          const existing = await customerRepository.findSyncedCustomer(payload.hostId, localId);
          if (existing) return existing;
        }
        throw error.original;
      }
      throw error;
    }
  }

  async createCustomer(payload: any, transaction?: Transaction): Promise<any> {
    const { customerMedia, customerAttribute, assignedUserIds, ...otherPayload } = payload;
    const currentUnixTime = DateTimeFormatUtil.getCurrentUnixTime();

    // Validate required fields
    this.validateCustomer(payload);
    const otherAreaName: unknown = otherPayload.otherAreaName;
    if (otherAreaName != null && (
      typeof otherAreaName !== 'string' ||
      !otherAreaName.trim() ||
      Array.from(otherAreaName.trim()).length > 150
    )) {
      throw createConfiguredError('VALIDATION_ERROR', 'otherAreaName must contain 1 to 150 characters or be null');
    }
    const distanceMeters: unknown = otherPayload.distanceMeters;
    if (distanceMeters != null && (
      typeof distanceMeters !== 'number' ||
      !Number.isInteger(distanceMeters) ||
      distanceMeters < 0 ||
      distanceMeters > 999999
    )) {
      throw createConfiguredError('VALIDATION_ERROR', 'distanceMeters must be an integer between 0 and 999999 or null');
    }
    await this.validateArea(otherPayload.hostId, otherPayload.areaId);

    const createCustomerResult = await customerRepository.createCustomer({
      localId: otherPayload.localId,
      hostId: otherPayload.hostId,
      customerCode: otherPayload.customerCode,
      customerName: otherPayload.customerName,
      customerTypeId: otherPayload.customerTypeId,
      areaId: otherPayload.areaId,
      otherAreaName: typeof otherAreaName === 'string' ? otherAreaName.trim() : otherAreaName,
      distanceMeters,
      contactPerson: otherPayload.contactPerson,
      email: otherPayload.email,
      mobile: otherPayload.mobile,
      alternateMobile: otherPayload.alternateMobile,
      gstNumber: otherPayload.gstNumber,
      panNumber: otherPayload.panNumber,
      addressLine1: otherPayload.addressLine1,
      addressLine2: otherPayload.addressLine2,
      city: otherPayload.city,
      stateName: otherPayload.stateName,
      stateIsoCode: otherPayload.stateIsoCode,
      postalCode: otherPayload.postalCode,
      countryName: otherPayload.countryName,
      countryIsoCode: otherPayload.countryIsoCode,
      remarks: otherPayload.remarks,
      isEnabled: otherPayload.isEnabled !== undefined ? otherPayload.isEnabled : 1, // Default to enabled if not provided
      createdAt: currentUnixTime,
      createdByUserType: otherPayload.createdByUserType || 'ADMIN',
      createdByUserId: otherPayload.createdByUserId || null,
      approvalStatus: otherPayload.approvalStatus || 'APPROVED',
      latitude: otherPayload.latitude,
      longitude: otherPayload.longitude,
    }, transaction);

    if (createCustomerResult?.id) {
      if (customerMedia && Array.isArray(customerMedia)) {
        //Now customer is created, so we can save the media with the customerId
        for (const media of customerMedia) {
          if (!media.mediaId) {
            await customerRepository.saveCustomerMedia({
              hostId: otherPayload.hostId,
              customerId: createCustomerResult.id,
              mediaUrl: media.mediaUrl,
              mediaType: 'IMAGE',
              fileName: media.fileName,
              isPrimary: media.isPrimary || 0,
              sortOrder: media.sortOrder || 0,
              isEnabled: media.isEnabled !== undefined ? media.isEnabled : 1,
              createdAt: currentUnixTime,
            }, transaction);
          } else {
            await customerRepository.updateCustomerMedia({
              updatePayload: {
                customerId: createCustomerResult.id,
                isEnabled: media.isEnabled || 1, // Default to enabled if not provided
                updatedAt: currentUnixTime,
              },
              where: {
                id: media.mediaId,
                hostId: otherPayload.hostId,
              },
            }, transaction);
          }
        }
      }

      if (customerAttribute && Array.isArray(customerAttribute)) {
        // Now customer is created, so we can save the attributes with the customerId
        await customerRepository.saveCustomerAttributes({
          hostId: otherPayload.hostId,
          customerId: createCustomerResult.id,
          attributes: customerAttribute,
          createdAt: currentUnixTime,
        }, transaction);
      }

      if (assignedUserIds && Array.isArray(assignedUserIds)) {
        // Now customer is created, so we can save the assigned users with the customerId
        await customerRepository.saveCustomerUserAssignments({
          hostId: otherPayload.hostId,
          customerId: createCustomerResult.id,
          userIds: assignedUserIds,
          createdAt: currentUnixTime,
        }, transaction);
      }
    }

    return createCustomerResult?.get({ plain: true }) || createCustomerResult;
  }

  async getCustomerById(payload: any): Promise<any> {
    const { hostId, customerId } = payload;

    if (!hostId || !customerId) {
      throw createConfiguredError(
        'VALIDATION_ERROR',
        'Missing required fields: hostId and customerId'
      );
    }

    const customer = await customerRepository.getCustomerById({
      hostId,
      customerId,
    });

    return customer;
  }

  async updateCustomer(payload: any): Promise<any> {
    const { customerId, customerMedia, customerAttribute, assignedUserIds, ...otherPayload } =
      payload;
    const currentUnixTime = DateTimeFormatUtil.getCurrentUnixTime();

    // Validate required fields
    if (!customerId) {
      throw createConfiguredError('VALIDATION_ERROR', 'Missing required field: customerId');
    }

    // Validate other required fields for update
    this.validateCustomer(payload);

    // Check if the customer exists before updating
    const existingCustomer = await customerRepository.getCustomerById({
      hostId: otherPayload.hostId,
      customerId: customerId,
    });
    //console.log('############################# existingCustomer:', existingCustomer);
    if (!existingCustomer || !existingCustomer.data) {
      throw createConfiguredError('CUSTOMER_NOT_FOUND', 'Customer not found.');
    }
    await this.validateArea(otherPayload.hostId, otherPayload.areaId);

    const updateCustomerResult = await customerRepository.updateCustomer({
      updatePayload: {
        customerCode: otherPayload.customerCode,
        customerName: otherPayload.customerName,
        customerTypeId: otherPayload.customerTypeId,
        ...(otherPayload.areaId !== undefined ? { areaId: otherPayload.areaId } : {}),
        contactPerson: otherPayload.contactPerson,
        email: otherPayload.email,
        mobile: otherPayload.mobile,
        alternateMobile: otherPayload.alternateMobile,
        gstNumber: otherPayload.gstNumber,
        panNumber: otherPayload.panNumber,
        addressLine1: otherPayload.addressLine1,
        addressLine2: otherPayload.addressLine2,
        city: otherPayload.city,
        stateName: otherPayload.stateName,
        stateIsoCode: otherPayload.stateIsoCode,
        postalCode: otherPayload.postalCode,
        countryName: otherPayload.countryName,
        countryIsoCode: otherPayload.countryIsoCode,
        remarks: otherPayload.remarks,
        isEnabled: otherPayload.isEnabled !== undefined ? otherPayload.isEnabled : 1, // Default to enabled if not provided
        updatedAt: currentUnixTime,
      },
      where: {
        id: customerId,
        hostId: otherPayload.hostId,
      },
    });

    // Handle Product Media - Add, Update, Delete
    if (
      customerMedia ||
      (existingCustomer.data.customerMedia && existingCustomer.data.customerMedia.length > 0)
    ) {
      const existingMediaIds =
        existingCustomer.data.customerMedia?.map((m: any) => Number(m.mediaId)) || [];
      const payloadMediaIds = customerMedia?.map((m: any) => Number(m.mediaId)) || [];
      //console.log('############################# existingMediaIds:', existingMediaIds);
      //console.log('############################# payloadMediaIds:', payloadMediaIds);

      // Media to ADD (in payload but not in existing)
      const mediaToAdd =
        customerMedia?.filter((m: any) => !existingMediaIds.includes(Number(m.mediaId))) || [];

      // Media to UPDATE (in both payload and existing)
      const mediaToUpdate =
        customerMedia?.filter((m: any) => existingMediaIds.includes(Number(m.mediaId))) || [];

      // Media to DELETE (in existing but not in payload)
      const mediaToDelete =
        existingCustomer.data.customerMedia?.filter(
          (m: any) => !payloadMediaIds.includes(Number(m.mediaId))
        ) || [];

      //console.log('############################# mediaToAdd:', mediaToAdd);
      //console.log('############################# mediaToUpdate:', mediaToUpdate);
      //console.log('############################# mediaToDelete:', mediaToDelete);

      // Execute ADD operations
      for (const media of mediaToAdd) {
        await customerRepository.updateCustomerMedia({
          updatePayload: {
            customerId: customerId,
            isEnabled: media.isEnabled || 1, // Default to enabled if not provided
            isPrimary: media.isPrimary || 0,
            sortOrder: media.sortOrder || 0,
            updatedAt: currentUnixTime,
          },
          where: {
            id: media.mediaId,
            hostId: otherPayload.hostId,
          },
        });
      }

      // Execute UPDATE operations
      for (const media of mediaToUpdate) {
        await customerRepository.updateCustomerMedia({
          updatePayload: {
            customerId: customerId,
            isEnabled: media.isEnabled || 1,
            isPrimary: media.isPrimary || 0,
            sortOrder: media.sortOrder || 0,
            updatedAt: currentUnixTime,
          },
          where: {
            id: media.mediaId,
            hostId: otherPayload.hostId,
          },
        });
      }

      // Execute DELETE operations (soft delete)
      if (mediaToDelete.length > 0) {
        await customerRepository.updateCustomerMedia({
          updatePayload: {
            isDeleted: 1,
            updatedAt: currentUnixTime,
          },
          where: {
            id: mediaToDelete.map((m) => Number(m.mediaId)),
            customerId: customerId,
            hostId: otherPayload.hostId,
          },
        });
      }
    }

    // Handle Product Attributes - Add, Update, Delete
    if (
      customerAttribute ||
      (existingCustomer.data.customerAttribute &&
        existingCustomer.data.customerAttribute.length > 0)
    ) {
      const existingAttributeIds =
        existingCustomer.data.customerAttribute?.map((a: any) => a.id) || [];
      const payloadAttributeIds = customerAttribute?.map((a: any) => a.attributeId || a.id) || [];

      // Attributes to ADD (in payload but not in existing)
      const attributesToAdd =
        customerAttribute?.filter(
          (a: any) => !existingAttributeIds.includes(a.attributeId || a.id)
        ) || [];
      if (attributesToAdd.length > 0) {
        await customerRepository.saveCustomerAttributes({
          hostId: otherPayload.hostId,
          customerId: customerId,
          attributes: attributesToAdd,
          createdAt: currentUnixTime,
        });
      }

      // Attributes to UPDATE (in both payload and existing)
      const attributesToUpdate =
        customerAttribute?.filter((a: any) =>
          existingAttributeIds.includes(a.attributeId || a.id)
        ) || [];
      for (const attr of attributesToUpdate) {
        await customerRepository.updateCustomerAttributes({
          updatePayload: {
            attributeGroup: attr.attributeGroup,
            attributeName: attr.attributeName,
            attributeValue: attr.attributeValue,
            attributeType: attr.attributeType,
            attributeUomId: attr.attributeUomId,
            isEnabled: attr.isEnabled !== undefined ? attr.isEnabled : 1,
            updatedAt: currentUnixTime,
          },
          where: {
            id: attr.attributeId || attr.id,
            hostId: otherPayload.hostId,
          },
        });
      }

      // Attributes to DELETE (in existing but not in payload)
      const attributesToDelete =
        existingCustomer.data.customerAttribute?.filter(
          (a: any) => !payloadAttributeIds.includes(a.id)
        ) || [];

      if (attributesToDelete.length > 0) {
        await customerRepository.updateCustomerAttributes({
          updatePayload: {
            isDeleted: 1,
            deletedAt: currentUnixTime,
          },
          where: {
            id: attributesToDelete.map((a) => a.attributeId || a.id),
            hostId: otherPayload.hostId,
          },
        });
      }
    }

    // Save assigned user IDs for the customer
    if (assignedUserIds) {
      const existingAssignments = await customerRepository.getCustomerUserAssignments({
        hostId: otherPayload.hostId,
        customerId,
      });
      const existingUserIds = existingAssignments.map((assignment: any) =>
        Number(assignment.userId)
      );
      const incomingUserIds = Array.isArray(assignedUserIds)
        ? [
            ...new Set(
              assignedUserIds
                .map((userId) => Number(userId))
                .filter((userId) => Number.isFinite(userId) && userId > 0)
            ),
          ]
        : [];
      const { toInsert, toDelete } = this.resolveCustomerUserAssignmentChanges(
        existingUserIds,
        incomingUserIds
      );

      if (toInsert.length > 0) {
        await customerRepository.saveCustomerUserAssignments({
          hostId: otherPayload.hostId,
          customerId: customerId,
          userIds: toInsert,
          createdAt: currentUnixTime,
        });
      }

      if (toDelete.length > 0) {
        await customerRepository.softDeleteCustomerUserAssignments({
          hostId: otherPayload.hostId,
          customerId: customerId,
          userIds: toDelete,
          deletedAt: currentUnixTime,
        });
      }
    }

    return {};
  }

  async deleteCustomerMedia(payload: { hostId: number; mediaId: number }): Promise<any> {
    const { hostId, mediaId } = payload;

    // Fetch the media details to get the publicId for deletion
    const mediaDetails = await customerRepository.getCustomerMediaById({ hostId, mediaId });
    if (!mediaDetails || !mediaDetails.data) {
      throw createConfiguredError('MEDIA_NOT_FOUND', 'Customer media not found.');
    }

    // Ensure the media has a publicId for deletion
    const publicId = mediaDetails.data.publicId;
    if (!publicId) {
      throw createConfiguredError('MEDIA_NOT_FOUND', 'Customer media public ID not found.');
    }

    // Delete media from storage
    const deleteResult = await deleteMediaFromStorage(publicId);

    // Check if the deletion was successful
    if (!deleteResult || deleteResult.result !== 'ok') {
      throw createConfiguredError('DELETE_FAILED', 'Failed to delete media from storage.');
    }

    // Soft Delete media record from the database
    const deleteMediaInDB = await customerRepository.updateCustomerMedia({
      updatePayload: {
        url: null,
        publicId: null,
        isEnabled: 0,
        isDeleted: 1,
        updatedAt: DateTimeFormatUtil.getCurrentUnixTime(),
      },
      where: {
        id: mediaId,
        hostId,
      },
    });

    // Check if the database update was successful
    if (!deleteMediaInDB) {
      throw createConfiguredError('DELETE_FAILED', 'Failed to delete customer media.');
    }
    return true;
  }

  async deleteCustomer(payload: { hostId: number; customerId: number }): Promise<any> {
    const { hostId, customerId } = payload;
    const currentUnixTime = DateTimeFormatUtil.getCurrentUnixTime();

    // Check if the product exists before deleting
    const existingProduct = await customerRepository.getCustomerById({
      hostId,
      customerId,
    });
    if (!existingProduct || !existingProduct.data) {
      throw createConfiguredError('CUSTOMER_NOT_FOUND', 'Customer not found.');
    }
    // Soft delete the product
    const deleteResult = await customerRepository.updateCustomer({
      updatePayload: {
        isDeleted: 1,
        updatedAt: currentUnixTime,
      },
      where: {
        id: customerId,
        hostId,
      },
    });
    if (!deleteResult) {
      throw createConfiguredError('DELETE_FAILED', 'Failed to delete customer.');
    }

    // Soft delete associated media
    if (existingProduct.data.customerMedia && existingProduct.data.customerMedia.length > 0) {
      for (const media of existingProduct.data.customerMedia) {
        await this.deleteCustomerMedia({
          hostId,
          mediaId: media.mediaId,
        });
      }
    }

    // Soft delete associated attributes
    if (
      existingProduct.data.customerAttribute &&
      existingProduct.data.customerAttribute.length > 0
    ) {
      const attributeIds = existingProduct.data.customerAttribute.map(
        (a: any) => a.attributeId || a.id
      );
      await customerRepository.updateCustomerAttributes({
        updatePayload: {
          isDeleted: 1,
          updatedAt: currentUnixTime,
        },
        where: {
          id: attributeIds,
          hostId,
        },
      });
    }

    return true;
  }

  async addCustomerType(payload: { hostId: number; customerType: string; createdByUserId: number }): Promise<any> {
    const { hostId, customerType, createdByUserId } = payload;

    // Check if the designation already exists for the host
    const existingCustomerType = await customerRepository.getCustomerTypes({
      hostId,
      filter: { customerTypeName: customerType },
    });
    if (existingCustomerType && existingCustomerType.data && existingCustomerType.data.length > 0) {
      throw createConfiguredError('DUPLICATE_CUSTOMER_TYPE', 'Customer type already exists');
    }

    const result = await customerRepository.addCustomerType({
      hostId,
      customerType,
      createdByUserId,
    });

    if (!result) {
      throw createConfiguredError('ADD_FAILED', 'Failed to add customer type.');
    }

    return result;
  }

  async updateCustomerType(payload: {
    hostId: number;
    customerTypeId: number;
    customerType: string;
  }): Promise<any> {
    const { hostId, customerTypeId, customerType } = payload;

    // Check if the designation already exists for the host
    const existingCustomerType = await customerRepository.getCustomerTypes({
      hostId,
      filter: { customerTypeName: customerType, excludeId: customerTypeId },
    });
    if (existingCustomerType && existingCustomerType.data && existingCustomerType.data.length > 0) {
      throw createConfiguredError('DUPLICATE_CUSTOMER_TYPE', 'Customer type already exists');
    }

    const result = await customerRepository.updateCustomerType({
      hostId,
      customerType,
      customerTypeId,
    });

    if (!result) {
      throw createConfiguredError('UPDATE_FAILED', 'Failed to update customer type.');
    }

    return result;
  }

  async updateApprovalStatus(payload: {
    hostId: number;
    customerId: number;
    approvalStatus: string;
    approvalReason?: string;
    approvalByUserId?: number;
  }): Promise<any> {
    const { hostId, customerId, approvalStatus, approvalReason, approvalByUserId } = payload;

    const result = await customerRepository.updateCustomer({
      updatePayload: {
        approvalStatus,
        approvalReason,
        approvalByUserId,
        approvalAt: DateTimeFormatUtil.getCurrentUnixTime(),
      },
      where: {
        hostId,
        id: customerId,
      },
    });

    if (!result) {
      throw createConfiguredError('UPDATE_FAILED', 'Failed to update approval status.');
    }

    return result;
  }

  async updateBulkApprovalStatus(
    payload: UpdateBulkCustomerApprovalPayload
  ): Promise<{ updatedCount: number }> {
    const updatedCount = await customerRepository.updateBulkCustomerApproval(payload);
    return { updatedCount };
  }
}

export default new CustomerService();
