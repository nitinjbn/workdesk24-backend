import { FindAndCountOptions, Op, Transaction, UniqueConstraintError } from 'sequelize';
import db, {
  Product,
  ProductAttribute,
  ProductBrand,
  ProductMedia,
  ProductCategory,
  UOM,
  CustomerType,
  Customer,
  Area,
  CustomerMedia,
  CustomerAttribute,
  UserDailySummary,
} from '../../../models';
import moment from 'moment-timezone';
import { CONFIG } from '../../../config/constants';
import {
  GetCustomersPayload,
  GetAllCustomersPayload,
  CustomerNameListItem,
  GetProductDetailsByIdPayload,
  ReportResponse,
  SingleRecordResponse,
  ProductMediaResponse,
  GetProductMediaDetailsByIdPayload,
  GetProductAttributesDetailsByIdPayload,
  SaveProductMediaPayload,
  SaveProductAttributesPayload,
  SaveCustomerMediaPayload,
  SaveCustomerAttributesPayload,
  UpdateBulkCustomerApprovalPayload,
} from '../types/master.types';
import baseReportHelper from '../helpers/base-report.helper';
import { buildCommonReportOrder } from './user-scoped-report.helper';
import { DateTimeFormatUtil } from '../../../shared/utils/date-time-format.util';
import CustomerUserAssignment from '../../../models/schemas/CustomerUserAssignment';

//type ProductInstance = typeof Product.prototype;

export class CustomerCreateUniqueError extends Error {
  constructor(public readonly original: UniqueConstraintError) {
    super('Customer creation encountered a unique constraint');
  }
}

export class customerRepository {
  transaction<T>(work: (transaction: Transaction) => Promise<T>): Promise<T> {
    return db.sequelize.transaction(work);
  }

  findSyncedCustomer(hostId: number, localId: string) {
    return Customer.findOne({
      attributes: ['id'],
      where: { hostId, localId, isDeleted: 0 },
      raw: true,
    });
  }

  async findCustomerByMobile({
    hostId, mobiles,
  }: { hostId: number; mobiles: string[] }): Promise<typeof Customer.prototype | null> {
    return Customer.findOne({
      attributes: ['id'],
      where: { hostId, mobile: { [Op.in]: mobiles }, isDeleted: 0 },
      order: [['id', 'ASC']],
    });
  }

  async getCustomerTypes(params: {
    hostId: number;
    filter?: Record<string, unknown>;
    page?: number;
    limit?: number;
    sortBy?: string;
    sortOrder?: 'ASC' | 'DESC';
  }): Promise<ReportResponse<any>> {
    const { page, limit, filter, hostId, sortBy, sortOrder } = params;
    const { offset } = baseReportHelper.normalizePagination({ page, limit });
    // const order = buildCommonReportOrder(sortBy as any, sortOrder, {
    //   createdAt: 'createdAt'
    // });
    let order = [];
    if (sortBy && sortOrder) {
      order = [[sortBy, sortOrder]];
    }

    const where: any = {
      hostId,
      isDeleted: 0,
    };
    if (filter) {
      if (filter.id || filter.categoryId) {
        where.id = filter.categoryId || filter.id;
      }
      if (filter.customerTypeName) {
        where.customerTypeName = {
          [Op.like]: `%${(filter.customerTypeName as string).trim()}%`,
        };
      }
      if (filter.excludeId) {
        where.id = {
          [Op.ne]: filter.excludeId,
        };
      }
    }
    const query: FindAndCountOptions<any> = {
      attributes: {
        exclude: ['id', 'hostId', 'isDeleted', 'deletedAt'],
        include: [[db.Sequelize.col('CustomerType.id'), 'customerTypeId']],
      },
      where,
      order,
      logging: console.log, // Enable logging for debugging
    };

    if (page && limit) {
      query.limit = limit;
      query.offset = offset;

      const { rows, count } = await CustomerType.findAndCountAll(query);

      return {
        data: rows,
        pagination: baseReportHelper.buildPagination(count, page, limit),
      };
    } else {
      const rows = await CustomerType.findAll(query);
      return {
        data: rows,
      };
    }
  }

  async getAllCustomers(
    params: GetAllCustomersPayload
  ): Promise<ReportResponse<CustomerNameListItem, 'customers'>> {
    const { hostId, page, limit, filters } = params;
    const approvalStatus = filters?.approvalStatus;
    const query: FindAndCountOptions<InstanceType<typeof Customer>['_attributes']> = {
      attributes: [
        'id',
        'customerName',
        'customerCode',
        [db.Sequelize.col('customerTypeDetails.customerTypeName'), 'customerType'],
      ],
      where: {
        hostId,
        isDeleted: 0,
        ...(Array.isArray(approvalStatus)
          ? { approvalStatus: { [Op.in]: approvalStatus } }
          : approvalStatus
            ? { approvalStatus }
            : {}),
      },
      include: [
        {
          model: CustomerType,
          as: 'customerTypeDetails',
          attributes: [],
          where: { hostId, isDeleted: 0 },
          required: false,
        },
      ],
      order: [
        ['customerName', 'ASC'],
        ['id', 'ASC'],
      ],
    };

    const toListItem = (customer: InstanceType<typeof Customer>): CustomerNameListItem => {
      const customerType = customer.get('customerType');
      return {
        id: customer.id,
        customerName: customer.customerName,
        customerCode: customer.customerCode ?? null,
        customerType: typeof customerType === 'string' ? customerType : null,
      };
    };

    if (page === undefined || limit === undefined) {
      const rows = await Customer.findAll(query);
      return { customers: rows.map(toListItem) };
    }

    const pagination = baseReportHelper.normalizePagination({ page, limit });
    const { rows, count } = await Customer.findAndCountAll({
      ...query,
      limit: pagination.limit,
      offset: pagination.offset,
    });
    return {
      customers: rows.map(toListItem),
      pagination: baseReportHelper.buildPagination(count, pagination.page, pagination.limit),
    };
  }

  private buildCustomerFilterWhere(
    hostId: number,
    filter?: GetCustomersPayload['filter'] | UpdateBulkCustomerApprovalPayload['filter']
  ): any {
    const where: any = {
      hostId,
      isDeleted: 0,
    };
    if (!filter) {
      return where;
    }

    if (filter.searchKey?.trim()) {
      const searchKey = filter.searchKey.trim();
      where[Op.or] = [
        { customerName: { [Op.like]: `%${searchKey}%` } },
        { customerCode: { [Op.like]: `%${searchKey}%` } },
        { contactPerson: { [Op.like]: `%${searchKey}%` } },
        { email: { [Op.like]: `%${searchKey}%` } },
        { mobile: { [Op.like]: `%${searchKey}%` } },
      ];
    }
    if (filter.id || filter.customerId) {
      where.id = filter.customerId || filter.id;
    }
    if (filter.customerName) {
      where.customerName = { [Op.like]: `%${filter.customerName.trim()}%` };
    }
    if (filter.customerCode) {
      where.customerCode = filter.customerCode;
    }
    if (filter.customerTypeId) {
      where.customerTypeId = filter.customerTypeId;
    }
    if (filter.approvalStatus && filter.approvalStatus != 'ALL') {
      where.approvalStatus = filter.approvalStatus;
    }
    if (filter.createdByUserType) {
      where.createdByUserType = filter.createdByUserType;
    }
    if (filter.createdByUserId && filter.createdByUserId != -2) {
      if (filter.createdByUserId == -1) {
        where.createdByUserType = 'ADMIN';
      } else {
        where.createdByUserId = filter.createdByUserId;
      }
    }
    if (filter.approvalAt) {
      if (filter.approvalAt.from) {
        where.approvalAt = { ...(where.approvalAt || {}), [Op.gte]: filter.approvalAt.from };
      }
      if (filter.approvalAt.to) {
        where.approvalAt = { ...(where.approvalAt || {}), [Op.lte]: filter.approvalAt.to };
      }
    }
    if ('createdAt' in filter && filter.createdAt) {
      if (filter.createdAt.from !== undefined) {
        where.createdAt = { ...(where.createdAt || {}), [Op.gte]: filter.createdAt.from };
      }
      if (filter.createdAt.to !== undefined) {
        where.createdAt = { ...(where.createdAt || {}), [Op.lte]: filter.createdAt.to };
      }
    }
    return where;
  }

  async updateBulkCustomerApproval(
    payload: UpdateBulkCustomerApprovalPayload
  ): Promise<number> {
    const { hostId, filter, approvalStatus, approvalReason, approvalByUserId } = payload;
    const where = this.buildCustomerFilterWhere(hostId, filter);
    where.approvalStatus = 'PENDING';

    const [updatedCount] = await Customer.update(
      {
        approvalStatus,
        approvalReason,
        approvalByUserId,
        approvalAt: DateTimeFormatUtil.getCurrentUnixTime(),
      },
      { where }
    );
    return updatedCount;
  }

  async getCustomers(params: GetCustomersPayload): Promise<ReportResponse<any>> {
    const { page, limit, filter, hostId, sortBy, sortOrder, download } = params;
    const { offset } = baseReportHelper.normalizePagination({ page, limit });
    let order: any = [
      ['createdAt', 'DESC'],
      ['updatedAt', 'DESC'],
    ];

    if (sortBy && sortOrder) {
      order = [[sortBy, sortOrder]];
    }
    const where = this.buildCustomerFilterWhere(hostId, filter);
    const query: FindAndCountOptions<any> = {
      attributes: {
        include: [
          [db.Sequelize.col('Customer.id'), 'customerId'],
          [db.Sequelize.col('customerTypeDetails.customerTypeName'), 'customerTypeName'],
          [db.Sequelize.col('areaDetails.name'), 'areaName'],
          [db.Sequelize.col('createdByUser.name'), 'createdByUserName'],
        ],
        exclude: ['id', 'hostId', 'isDeleted', 'deletedAt'],
      },
      where,
      include: [
        {
          model: db.User,
          as: 'createdByUser',
          attributes: [],
          required: false,
        },
        {
          model: Area,
          as: 'areaDetails',
          attributes: [],
          where: { hostId },
          required: false,
        },
        {
          attributes: [],
          model: CustomerType,
          where: {
            isDeleted: 0,
          },
          as: 'customerTypeDetails',
          required: false,
        },
        {
          attributes: {
            include: [['id', 'mediaId']],
            exclude: [
              'id',
              'hostId',
              'customerId',
              'isEnabled',
              'isDeleted',
              'deletedAt',
              'createdAt',
              'updatedAt',
            ],
          },
          model: CustomerMedia,
          where: {
            isDeleted: 0,
            isEnabled: 1,
          },
          as: 'customerMedia',
          separate: true,
          order: [['sortOrder', 'ASC']],
          required: false,
        },
        {
          attributes: {
            exclude: [
              'hostId',
              'customerId',
              'isEnabled',
              'isDeleted',
              'deletedAt',
              'createdAt',
              'updatedAt',
            ],
          },
          model: CustomerAttribute,
          where: {
            isDeleted: 0,
          },
          as: 'customerAttribute',
          separate: true,
          order: [['sortOrder', 'ASC']],
          required: false,
        },
        {
          model: CustomerUserAssignment,
          as: 'customerUserAssignments',
          attributes: ['userId'],
          where: {
            isDeleted: 0,
          },
          separate: true,
          required: false,
          include: [
            {
              model: db.User,
              as: 'user',
              attributes: ['id', 'name', 'employeeCode'],
              where: {
                isDeleted: 0,
              },
              required: true,
            },
          ],
        },
      ],
      order,
      logging: console.log, // Enable logging for debugging
    };

    const mapAssignedUsers = (customer: any) => {
      const customerData = customer.toJSON();
      const assignments = Array.isArray(customerData.customerUserAssignments)
        ? customerData.customerUserAssignments
        : [];

      customerData.assignedUsers = assignments.map((assignment: any) => ({
        userId: Number(assignment?.userId ?? assignment?.user?.id ?? 0),
        employeeName: String(assignment?.user?.name || ''),
        employeeCode: String(assignment?.user?.employeeCode || ''),
      }));

      delete customerData.customerUserAssignments;
      return customerData;
    };

    if (page && limit && download !== true) {
      query.limit = limit;
      query.offset = offset;

      const { rows, count } = await Customer.findAndCountAll(query);

      return {
        data: rows.map(mapAssignedUsers),
        pagination: baseReportHelper.buildPagination(count, page, limit),
      };
    } else {
      const rows = await Customer.findAll(query);
      return {
        data: rows.map(mapAssignedUsers),
      };
    }
  }

  async getCustomerById(params: { hostId: number; customerId: number }): Promise<any> {
    const { hostId, customerId } = params;

    const where: any = {
      id: customerId,
      hostId,
      isDeleted: 0,
    };

    const query: FindAndCountOptions<any> = {
      attributes: {
        exclude: ['id', 'isEnabled', 'isDeleted', 'deletedAt', 'createdAt', 'updatedAt'],
        include: [
          [db.Sequelize.col('Customer.id'), 'customerId'],
          [db.Sequelize.col('customerTypeDetails.customerTypeName'), 'customerTypeName'],
          [db.Sequelize.col('areaDetails.name'), 'areaName'],
        ],
      },
      where,
      include: [
        {
          model: Area,
          as: 'areaDetails',
          attributes: [],
          where: { hostId },
          required: false,
        },
        {
          attributes: [],
          model: CustomerType,
          where: {
            isDeleted: 0,
          },
          as: 'customerTypeDetails',
          required: false,
        },
        {
          attributes: {
            include: [['id', 'mediaId']],
            exclude: [
              'id',
              'hostId',
              'customerId',
              'isEnabled',
              'isDeleted',
              'deletedAt',
              'createdAt',
              'updatedAt',
            ],
          },
          model: CustomerMedia,
          where: {
            isDeleted: 0,
            isEnabled: 1,
          },
          as: 'customerMedia',
          separate: true,
          order: [['sortOrder', 'ASC']],
          required: false,
        },
        {
          attributes: {
            exclude: [
              'hostId',
              'customerId',
              'isEnabled',
              'isDeleted',
              'deletedAt',
              'createdAt',
              'updatedAt',
            ],
          },
          model: CustomerAttribute,
          where: {
            isDeleted: 0,
          },
          as: 'customerAttribute',
          separate: true,
          order: [['sortOrder', 'ASC']],
          required: false,
        },
        {
          model: CustomerUserAssignment,
          as: 'customerUserAssignments',
          attributes: ['userId'],
          where: {
            isDeleted: 0,
          },
          required: false,
          include: [
            {
              model: db.User,
              as: 'user',
              attributes: ['id', 'name', 'employeeCode'],
              where: {
                isDeleted: 0,
              },
              required: true,
            },
          ],
        },
      ],
      logging: console.log, // Enable logging for debugging
    };

    const customerDetails = await Customer.findOne(query);
    const customerData: any = customerDetails?.toJSON
      ? customerDetails.toJSON()
      : customerDetails || {};

    if (customerData) {
      customerData.assignedUsers = (customerData.customerUserAssignments || []).map(
        (assignment: any) => ({
          userId: Number(assignment?.userId ?? assignment?.user?.id ?? 0),
          employeeName: String(assignment?.user?.name || ''),
          employeeCode: String(assignment?.user?.employeeCode || ''),
        })
      );
      delete customerData.customerUserAssignments;
    }

    return {
      data: customerData,
    };
  }

  async saveCustomerMedia(params: SaveCustomerMediaPayload, transaction?: Transaction): Promise<any> {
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
      createdAt,
    } = params;
    const newMedia = await CustomerMedia.create({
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
      createdAt,
    }, { transaction });

    return newMedia;
  }

  async updateCustomerMedia(params: any, transaction?: Transaction): Promise<any> {
    const { updatePayload, where } = params;
    const updateResult = await CustomerMedia.update(updatePayload, {
      where,
      transaction,
    });

    return updateResult;
  }

  async saveCustomerAttributes(params: SaveCustomerAttributesPayload, transaction?: Transaction): Promise<any[]> {
    const { hostId, customerId, attributes, createdAt } = params;

    if (!attributes?.length) {
      return [];
    }

    const rows = attributes.map((attribute) => ({
      hostId,
      customerId,
      attributeGroup: attribute.attributeGroup || null,
      attributeName: attribute.attributeName,
      attributeValue: attribute.attributeValue,
      attributeType: attribute.attributeType || null,
      attributeUomId: attribute.attributeUomId,
      sortOrder: attribute.sortOrder || 0,
      isEnabled: attribute.isEnabled || 1,
      createdAt,
    }));

    return CustomerAttribute.bulkCreate(rows, { transaction });
  }

  async createCustomer(params: any, transaction?: Transaction): Promise<any> {
    const {
      localId,
      hostId,
      customerCode,
      customerName,
      customerTypeId,
      areaId,
      otherAreaName,
      distanceMeters,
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
      createdByUserType,
      createdByUserId,
      approvalStatus,
      latitude,
      longitude,
    } = params;
    const data = {
      localId,
      hostId,
      customerCode,
      customerName,
      customerTypeId,
      areaId,
      otherAreaName,
      distanceMeters,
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
      createdByUserType,
      createdByUserId,
      approvalStatus,
      latitude,
      longitude,
      createdAt: DateTimeFormatUtil.getCurrentUnixTime(),
    };

    if (createdByUserType !== 'USER') {
      return Customer.create(data);
    }

    const reportDay = moment.unix(data.createdAt).tz(CONFIG.REPORTING.TIMEZONE).startOf('day');
    const reportDate = reportDay.unix();
    const nextReportDate = reportDay.clone().add(1, 'day').unix();
    const createAppCustomer = async (transaction: Transaction) => {
      const summary = await UserDailySummary.findOne({
        where: { hostId, userId: createdByUserId, reportDate, isDeleted: 0 },
        transaction,
        lock: transaction.LOCK.UPDATE,
      });
      let customer;
      try {
        customer = await Customer.create(data, { transaction });
      } catch (error) {
        if (error instanceof UniqueConstraintError && typeof localId === 'string' && localId.length > 0) {
          throw new CustomerCreateUniqueError(error);
        }
        throw error;
      }
      if (summary) {
        const totalCustomersCreated = await Customer.count({
          where: {
            hostId,
            createdByUserId,
            createdByUserType: 'USER',
            createdAt: { [Op.gte]: reportDate, [Op.lt]: nextReportDate },
            isDeleted: 0,
          },
          transaction,
        });
        await summary.update(
          { totalCustomersCreated, updatedAt: data.createdAt },
          { transaction }
        );
      }
      return customer;
    };
    return transaction ? createAppCustomer(transaction) : db.sequelize.transaction(createAppCustomer);
  }

  async getCustomerMediaById(params: { hostId: number; mediaId: number }): Promise<any> {
    const { hostId, mediaId } = params;

    const where: any = {
      id: mediaId,
      hostId,
      isDeleted: 0,
    };

    const query: FindAndCountOptions<any> = {
      attributes: {
        exclude: ['hostId', 'customerId', 'isDeleted', 'deletedAt'],
      },
      where,
      raw: true,
      logging: console.log, // Enable logging for debugging
    };

    const mediaDetails = await CustomerMedia.findOne(query);
    return {
      data: mediaDetails,
    };
  }

  async updateCustomer(params: any): Promise<any> {
    const { updatePayload, where } = params;
    const updateResult = await Customer.update(updatePayload, {
      where,
    });
    return updateResult;
  }

  async updateCustomerAttributes(params: any): Promise<any> {
    const { updatePayload, where } = params;
    const updateResult = await CustomerAttribute.update(updatePayload, {
      where,
    });
    return updateResult;
  }

  async addCustomerType(payload: { hostId: number; customerType: string; createdByUserId: number }): Promise<any> {
    const { hostId, customerType, createdByUserId } = payload;
    const result = await CustomerType.create({
      hostId,
      customerTypeName: customerType,
      createdAt: DateTimeFormatUtil.getCurrentUnixTime(),
      createdByUserId,
    });
    return result.toJSON();
  }

  async updateCustomerType(payload: {
    hostId: number;
    customerTypeId: number;
    customerType: string;
  }): Promise<any> {
    const { hostId, customerTypeId, customerType } = payload;
    const [updatedCount] = await CustomerType.update(
      {
        customerTypeName: customerType,
        updatedAt: DateTimeFormatUtil.getCurrentUnixTime(),
      },
      {
        where: {
          id: customerTypeId,
          hostId,
        },
      }
    );

    if (updatedCount === 0) {
      throw new Error('Failed to update customer type');
    }

    return {
      customerTypeId,
    };
  }

  async lockCustomerForAssignment(hostId: number, customerId: number, transaction: Transaction) {
    return Customer.findOne({
      attributes: ['id'],
      where: { id: customerId, hostId, isDeleted: 0 },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
  }

  async getCustomerUserAssignments(
    params: { hostId: number; customerId: number },
    transaction?: Transaction
  ): Promise<Array<{ userId: number }>> {
    const { hostId, customerId } = params;

    return CustomerUserAssignment.findAll({
      attributes: ['userId'],
      where: {
        hostId,
        customerId,
        isDeleted: 0,
      },
      raw: true,
      transaction,
      lock: transaction ? transaction.LOCK.UPDATE : undefined,
    });
  }

  async saveCustomerUserAssignments(
    payload: {
      hostId: number;
      customerId: number;
      userIds: number[];
      createdAt: number;
    },
    transaction?: Transaction
  ): Promise<any> {
    const { hostId, customerId, userIds, createdAt } = payload;
    const result = await CustomerUserAssignment.bulkCreate(
      userIds.map((userId) => ({
        hostId,
        customerId,
        userId,
        createdAt,
      })),
      { transaction }
    );
    return result;
  }

  async softDeleteCustomerUserAssignments(payload: {
    hostId: number;
    customerId: number;
    userIds: number[];
    deletedAt: number;
  }): Promise<any> {
    const { hostId, customerId, userIds, deletedAt } = payload;

    return CustomerUserAssignment.update(
      {
        isDeleted: 1,
        deletedAt,
        updatedAt: deletedAt,
      },
      {
        where: {
          hostId,
          customerId,
          userId: {
            [Op.in]: userIds,
          },
          isDeleted: 0,
        },
      }
    );
  }

  async getCustomerByLocalId(localId: string): Promise<any> {
    return Customer.findOne({
      where: {
        localId,
        isDeleted: 0,
      },
      raw: true,
    });
  }
}

export default new customerRepository();
