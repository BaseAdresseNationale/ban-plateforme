export interface ApiResponseWriter {
  status(code: number): { json(body: unknown): unknown }
}

interface ApiResponseBody<TResponse = unknown> {
  date: Date
  status: 'success' | 'error'
  message: string
  response: TResponse
}

export const handleApiResponse = <TResponse>(
  res: ApiResponseWriter,
  status: number,
  message: string,
  response: TResponse,
) => {
  res.status(status).json({
    date: new Date(),
    status: status >= 200 && status < 300 ? 'success' : 'error',
    message,
    response,
  } satisfies ApiResponseBody<TResponse>)
}
