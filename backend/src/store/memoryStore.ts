import {
  Address,
  Cart,
  Order,
  OrderConfirmation,
  Profile,
  User,
} from "../types";

export class MemoryStore {
  readonly usersById = new Map<string, User>();
  readonly userIdByEmail = new Map<string, string>();
  readonly profilesByUserId = new Map<string, Profile>();
  readonly addressesById = new Map<string, Address>();
  readonly cartsById = new Map<string, Cart>();
  readonly confirmationsById = new Map<string, OrderConfirmation>();
  readonly confirmationIdByTokenHash = new Map<string, string>();
  readonly ordersById = new Map<string, Order>();

  getActiveCartForUser(userId: string): Cart | undefined {
    for (const cart of this.cartsById.values()) {
      if (cart.user_id === userId && cart.status === "active") {
        return cart;
      }
    }
    return undefined;
  }

  getAddressesForUser(userId: string): Address[] {
    return [...this.addressesById.values()].filter((a) => a.user_id === userId);
  }

  getDefaultAddressForUser(userId: string): Address | undefined {
    const list = this.getAddressesForUser(userId);
    return list.find((a) => a.is_default) ?? list[0];
  }

  revokePendingConfirmationsForCart(userId: string, cartId: string): number {
    let count = 0;
    for (const conf of this.confirmationsById.values()) {
      if (
        conf.user_id === userId &&
        conf.cart_id === cartId &&
        conf.status === "pending"
      ) {
        conf.status = "revoked";
        count++;
      }
    }
    return count;
  }

  expireStaleConfirmations(nowMs: number = Date.now()): number {
    let count = 0;
    for (const conf of this.confirmationsById.values()) {
      if (conf.status === "pending" && Date.parse(conf.expires_at) <= nowMs) {
        conf.status = "expired";
        count++;
      }
    }
    return count;
  }

  getOrdersForUser(userId: string): Order[] {
    return [...this.ordersById.values()]
      .filter((o) => o.user_id === userId)
      .sort((a, b) => Date.parse(b.placed_at) - Date.parse(a.placed_at));
  }
}

export const store = new MemoryStore();
