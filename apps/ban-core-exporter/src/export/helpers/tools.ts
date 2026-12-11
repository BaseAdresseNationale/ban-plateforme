export const getQueryParams = (params: string[], allParams: Record<string, unknown>) =>
  params.map((param) => allParams?.[param] ?? null)
