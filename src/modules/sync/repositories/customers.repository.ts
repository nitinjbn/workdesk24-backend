import { Op, Transaction } from 'sequelize';
import db, {
  Customer,
  CustomerMedia,
  CustomerAttribute,
  CustomerType,
  CustomerUserAssignment,
  Area,
} from '../../../models';

export class CustomerRepository {
  async countCreatedByUser(
    hostId: number,
    userId: number,
    reportDate: number,
    nextReportDate: number,
    transaction: Transaction
  ): Promise<number> {
    // Use a current read after locking the summary, not an earlier sync transaction snapshot.
    const customers = await Customer.findAll({
      attributes: ['id'],
      where: {
        hostId,
        createdByUserId: userId,
        createdByUserType: 'USER',
        createdAt: { [Op.gte]: reportDate, [Op.lt]: nextReportDate },
        isDeleted: 0,
      },
      transaction,
      lock: transaction.LOCK.UPDATE,
    });
    return customers.length;
  }

  async findByLocalId(
    hostId: number,
    localId: string,
    transaction: Transaction
  ): Promise<typeof Customer.prototype | null> {
    return Customer.findOne({
      where: { hostId, localId, isDeleted: 0 },
      transaction,
    });
  }

  async getCustomers(payload) {
    const { hostId, userId } = payload;

    const query = {
      attributes: {
        exclude: [
          'id',
          'customerTypeId',
          'isEnabled',
          'isDeleted',
          'deletedAt',
          'createdAt',
          'updatedAt',
        ],
        include: [
          [db.Sequelize.col('Customer.id'), 'customerId'],
          [db.Sequelize.col('customerTypeDetails.customerTypeName'), 'customerType'],
          [db.Sequelize.col('areaDetails.name'), 'areaName'],
        ],
      },
      where: {
        hostId: hostId,
        isDeleted: 0,
        isEnabled: 1,
        [Op.and]: [
          {
            approvalStatus: ['APPROVED', 'PENDING'],
          },
          {
            [Op.or]: [
              { '$customerUserAssignments.id$': null },
              { '$customerUserAssignments.userId$': userId },
            ],
          },
        ],
      },
      include: [
        {
          attributes: [],
          model: Area,
          as: 'areaDetails',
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
          required: true,
        },
        {
          attributes: [],
          model: CustomerUserAssignment,
          as: 'customerUserAssignments',
          where: { hostId, isDeleted: 0 },
          required: false,
        },
        {
          attributes: {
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
          model: CustomerAttribute,
          where: {
            isDeleted: 0,
          },
          as: 'customerAttribute',
          separate: true,
          order: [['sortOrder', 'ASC']],
          required: false,
        },
      ],
      logging: console.log,
    };

    const rows = await Customer.findAll(query as any);
    const customers = rows.map((customer: any) => {
      const data = customer.toJSON();
      if (data.areaId != null) {
        const areaId = Number(data.areaId);
        if (!Number.isSafeInteger(areaId) || areaId <= 0) {
          throw new Error('Customer areaId cannot be represented as a safe positive integer');
        }
        data.areaId = areaId;
      } else {
        data.areaId = null;
      }
      data.customerAttribute = this.groupCustomerAttributes(data.customerAttribute);
      return data;
    });

    return customers;
  }

  private groupCustomerAttributes(attributes = []) {
    const groups = {};

    for (const attribute of attributes) {
      const group = attribute.attributeGroup || 'General';

      if (!groups[group]) {
        groups[group] = [];
      }

      groups[group].push({
        attributeName: attribute.attributeName,
        attributeValue: attribute.attributeValue,
        attributeType: attribute.attributeType,
        attributeUomId: attribute.attributeUomId,
        sortOrder: attribute.sortOrder,
      });
    }

    return Object.entries(groups).map(([groupName, attributes]) => ({
      groupName,
      attributes,
    }));
  }

  async getCustomerTypes(params: { hostId: number }): Promise<any> {
    const { hostId } = params;

    const where: any = {
      hostId,
      isDeleted: 0,
    };

    const query: any = {
      attributes: [[db.Sequelize.col('CustomerType.id'), 'customerTypeId'], 'customerTypeName'],
      where,
      order: [['customerTypeName', 'ASC']],
      raw: true,
      logging: console.log, // Enable logging for debugging
    };

    const customerTypes = await CustomerType.findAll(query);
    return customerTypes || [];
  }
}
