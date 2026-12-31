export interface ReportPaginationParams {
  page?: number | string | null;
  limit?: number | string | null;
}

export interface NormalizedPagination {
  page: number;
  limit: number;
  offset: number;
}

export class ReportPaginationHelper {
  normalizePagination(params: ReportPaginationParams): NormalizedPagination {
    const page = this.normalizePage(params.page);
    const limit = this.normalizeLimit(params.limit);

    return { page, limit, offset: (page - 1) * limit };
  }

  buildPagination(total: number, page: number, limit: number) {
    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);
    const hasNextPage = page < totalPages;
    const hasPreviousPage = page > 1 && total > 0;

    return {
      total,
      page,
      limit,
      totalPages,
      hasNextPage,
      hasPreviousPage,
      nextPage: hasNextPage ? page + 1 : null,
      previousPage: hasPreviousPage ? page - 1 : null,
    };
  }

  private normalizePage(page?: number | string | null): number {
    if (!page || Number.isNaN(Number(page))) return 1;
    return Math.max(1, Math.floor(Number(page)));
  }

  private normalizeLimit(limit?: number | string | null): number {
    if (!limit || Number.isNaN(Number(limit))) return 10;
    return Math.min(Math.max(1, Math.floor(Number(limit))), 100);
  }
}

export default new ReportPaginationHelper();
