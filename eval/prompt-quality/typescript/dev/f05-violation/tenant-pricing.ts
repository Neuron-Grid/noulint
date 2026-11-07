export type Tenant = { id: string; currency: string; markupPercent: number };

let currentTenant: Tenant = {
    id: "default",
    currency: "USD",
    markupPercent: 0,
};

export const setTenant = (tenant: Tenant): void => {
    currentTenant = tenant;
};

export type Product = { sku: string; baseCents: number };

export const priceFor = (product: Product): number =>
    Math.round(product.baseCents * (1 + currentTenant.markupPercent / 100));

export const priceLabel = (product: Product): string =>
    `${(priceFor(product) / 100).toFixed(2)} ${currentTenant.currency}`;

export const catalogLabels = (products: readonly Product[]): string[] =>
    products.map((product) => `${product.sku}: ${priceLabel(product)}`);
