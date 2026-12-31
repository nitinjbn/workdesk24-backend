import { Customer, Order, OrderProduct, OrderShareTemplate } from '../../../models';
import { applyUserAccessScope, type UserAccessScope } from '../../../shared/utils/user-access-scope.util';

export class OrderShareRepository {
  async findAuthorizedOrder(
    hostId: number,
    userId: number,
    orderId: number,
    userAccess?: UserAccessScope
  ): Promise<InstanceType<typeof Order> | null> {
    return Order.findOne({
      where: userAccess
        ? applyUserAccessScope({ id: orderId, hostId, isDeleted: 0 }, userAccess, 'userId')
        : { id: orderId, hostId, userId, isDeleted: 0 },
      include: [
        {
          model: OrderProduct,
          as: 'products',
          where: userAccess && userAccess.allowedUserIds !== null
            ? applyUserAccessScope({ hostId, isDeleted: 0 }, userAccess, 'userId')
            : { isDeleted: 0 },
          required: false,
        },
        {
          model: Customer,
          as: 'customer',
          required: false,
          where: { isDeleted: 0 },
        },
      ],
      order: [[{ model: OrderProduct, as: 'products' }, 'id', 'ASC']],
    });
  }

  async findTemplate(hostId: number): Promise<InstanceType<typeof OrderShareTemplate> | null> {
    return OrderShareTemplate.findOne({
      where: { hostId, isEnabled: 1, isDeleted: 0, isDefault: 1 },
      order: [['updatedAt', 'DESC'], ['createdAt', 'DESC'], ['id', 'DESC']],
    });
  }
}

export default new OrderShareRepository();
