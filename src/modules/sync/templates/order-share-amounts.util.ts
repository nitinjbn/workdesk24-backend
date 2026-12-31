interface SubtotalLine {
  mrp?: number | string | null;
  quantity?: number | string | null;
}

function toHundredths(value: number | string | null | undefined): bigint | null {
  if (value == null) return null;
  const match = /^(\d+)(?:\.(\d{1,2}))?$/.exec(String(value).trim());
  if (!match) return null;
  return BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0'));
}

export function formatOrderSubtotal(products: SubtotalLine[] | undefined): string {
  if (!products?.length) return 'N/A';

  let totalTenThousandths = 0n;
  for (const product of products) {
    const mrp = toHundredths(product.mrp);
    const quantity = toHundredths(product.quantity);
    if (mrp === null || quantity === null) return 'N/A';
    totalTenThousandths += mrp * quantity;
  }

  // Round the complete subtotal, not each line, to the nearest paise.
  const paise = (totalTenThousandths + 50n) / 100n;
  return `₹${(paise / 100n).toLocaleString('en-IN')}.${String(paise % 100n).padStart(2, '0')}`;
}
