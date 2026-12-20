import { Op } from 'sequelize';
import { CreatedAtRangeFilter, ReportPaginationMeta, ReportSortDirection, ReportSortDirectionInput } from '../types/report.types';
import { ReportPaginationHelper } from '../../../shared/utils/report-pagination.util';

export type { NormalizedPagination } from '../../../shared/utils/report-pagination.util';

export class BaseReportHelper extends ReportPaginationHelper {
  buildPagination(total: number, page: number, limit: number): ReportPaginationMeta {
    console.log("################## ", total, page, limit);
    return super.buildPagination(total, page, limit);
  }

  parseNumber(value?: number | string | null): number | null {
    if (value === undefined || value === null || value === '') {
      return null;
    }

    const parsedValue = Number(value);
    if (!Number.isFinite(parsedValue)) {
      return null;
    }

    return parsedValue;
  }

  normalizeSortDirection(direction?: ReportSortDirectionInput): ReportSortDirection {
    const normalizedDirection = (direction || 'DESC').toUpperCase();
    return normalizedDirection === 'ASC' ? 'ASC' : 'DESC';
  }

  buildCreatedAtFilter(
    createdAt?: number | string | CreatedAtRangeFilter
  ): Record<symbol, number | number[]> | number | undefined {
    if (createdAt === undefined || createdAt === null || createdAt === '') {
      return undefined;
    }

    if (typeof createdAt === 'number' || typeof createdAt === 'string') {
      const exactValue = this.parseNumber(createdAt);
      return exactValue === null ? undefined : exactValue;
    }

    const exactValue = this.parseNumber(createdAt.eq);
    if (exactValue !== null) {
      return exactValue;
    }

    const from = this.parseNumber(createdAt.from ?? createdAt.start ?? createdAt.gte);
    const to = this.parseNumber(createdAt.to ?? createdAt.end ?? createdAt.lte);

    if (from !== null && to !== null) {
      return {
        [Op.between]: [from, to],
      } as Record<symbol, number | number[]>;
    }

    if (from !== null) {
      return {
        [Op.gte]: from,
      } as Record<symbol, number | number[]>;
    }

    if (to !== null) {
      return {
        [Op.lte]: to,
      } as Record<symbol, number | number[]>;
    }

    return undefined;
  }

}

export default new BaseReportHelper();