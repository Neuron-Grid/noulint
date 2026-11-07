export type OrderStatus = "pending" | "shipped" | "delivered" | "cancelled";

export const statusLabel = (status: OrderStatus): string => {
    switch (status) {
        case "pending":
            return "Waiting for shipment";
        case "shipped":
            return "On its way";
        case "delivered":
            return "Delivered";
        case "cancelled":
            return "Cancelled";
    }
};

export const canCancel = (status: OrderStatus): boolean => status === "pending";

export const isFinal = (status: OrderStatus): boolean =>
    status === "delivered" || status === "cancelled";
