import { buildGstr1Package } from './gstr1.builder';
import {
  buildGstr1DispatchDetails,
  type Gstr1DispatchDetailsQuery,
  type Gstr1DispatchDetailsResult,
} from './gstr1.detail';
import { buildGstr1ExcelBuffer, gstr1ExportFilename } from './gstr1.excel-export';
import { listSellerGstins } from './gstr1.dispatch-query';
import { toGstr1ApiPackage, type Gstr1PackageResponse } from './gstr1.format';
import type { Gstr1Package } from './gstr1.types';

export class Gstr1Service {
  async preview(sellerGstin: string, calendarMonth: string): Promise<Gstr1PackageResponse> {
    const pkg = await buildGstr1Package(sellerGstin, calendarMonth);
    return toGstr1ApiPackage(pkg);
  }

  async exportWorkbook(
    sellerGstin: string,
    calendarMonth: string
  ): Promise<{ buffer: Buffer; filename: string; package: Gstr1Package }> {
    const pkg = await buildGstr1Package(sellerGstin, calendarMonth);
    const buffer = buildGstr1ExcelBuffer(pkg);
    const filename = gstr1ExportFilename(pkg);
    return { buffer, filename, package: pkg };
  }

  async sellerGstins(): Promise<string[]> {
    return listSellerGstins();
  }

  async dispatchDetails(query: Gstr1DispatchDetailsQuery): Promise<Gstr1DispatchDetailsResult> {
    return buildGstr1DispatchDetails(query);
  }
}

export const gstr1Service = new Gstr1Service();