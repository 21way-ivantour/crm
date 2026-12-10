/** Помилки домену з українськими повідомленнями для інтерфейсу */
export class AppError extends Error {
  constructor(public code: string, message: string, public status = 400, public details?: unknown) {
    super(message);
  }
}
export const notFound = (what = "Запис") => new AppError("not_found", `${what} не знайдено`, 404);
export const forbidden = () => new AppError("forbidden", "Недостатньо прав для цієї дії", 403);
export const unauthorized = () => new AppError("unauthorized", "Потрібно увійти в систему", 401);
export class ConflictError extends AppError {
  constructor(message: string, details?: unknown) {
    super("conflict", message, 409, details);
  }
}
