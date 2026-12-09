import {
  gstStateCodeFromGstin,
  isInterStateSupply,
  isRegisteredGstin,
  resolveGstStateCode,
} from '../../constants/gst-state-codes';
import type { SalesDocumentContext } from '../masters-india-sales-document.service';
import type { ExempBucket } from './gstr1.types';

/** GSTR exemp bucket: registered uses GSTIN states; unregistered uses ship-to vs seller. */
export function resolveExempBucket(ctx: SalesDocumentContext): ExempBucket {
  const sellerCode = gstStateCodeFromGstin(ctx.sellerGstin);
  if (isRegisteredGstin(ctx.buyerGstin)) {
    const inter = isInterStateSupply(ctx.sellerGstin, ctx.buyerGstin);
    return inter ? 'inter_registered' : 'intra_registered';
  }
  const shipCode = resolveGstStateCode(ctx.shipToAddress?.state, null);
  const inter =
    shipCode !== '00' && sellerCode !== shipCode
      ? true
      : shipCode === '00'
        ? ctx.interState
        : false;
  return inter ? 'inter_unregistered' : 'intra_unregistered';
}

export function isB2bBuyer(ctx: SalesDocumentContext): boolean {
  return isRegisteredGstin(ctx.buyerGstin);
}