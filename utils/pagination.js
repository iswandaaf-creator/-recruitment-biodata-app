/**
 * Optional pagination for JSON list endpoints.
 * Backward compatible: without ?page/?limit params the endpoint keeps its
 * old "return everything" behavior. With params, returns clamped values
 * (limit 1..500, page >= 1) plus SQL clause/params.
 */
function parsePagination(query = {}, maxLimit = 500) {
  const hasPage = query.page !== undefined && query.page !== '';
  const hasLimit = query.limit !== undefined && query.limit !== '';
  if (!hasPage && !hasLimit) {
    return { paginated: false, page: 1, limit: 0, offset: 0 };
  }
  let limit = parseInt(query.limit, 10);
  if (!Number.isFinite(limit) || limit <= 0) limit = 50;
  limit = Math.min(limit, maxLimit);
  let page = parseInt(query.page, 10);
  if (!Number.isFinite(page) || page < 1) page = 1;
  return { paginated: true, page, limit, offset: (page - 1) * limit };
}

function limitClause(p) {
  return p.paginated ? ' LIMIT ? OFFSET ?' : '';
}

function limitParams(p) {
  return p.paginated ? [p.limit, p.offset] : [];
}

module.exports = { parsePagination, limitClause, limitParams };
