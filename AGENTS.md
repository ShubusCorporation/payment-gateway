# Project Rules & Guidelines

## Tech Stack
- **Framework:** NestJS, TypeScript, Express
- **Validation:** `class-validator`, `class-transformer`
- **Testing:** Jest (`@nestjs/testing`)
- **Payments:** YooKassa API & Checkout Widget

---

## 1. Code Style & Formatting (Google Style Guide)
Follow the Google TypeScript Style Guide and HTML/CSS Style Guide strictly:
- **Indentation:** 2 spaces (no tabs).
- **Quotes:** Single quotes (`'`) for TS/JS strings; double quotes (`"`) for HTML attributes.
- **Semicolons:** Always terminate statements with semicolons (`;`).
- **Naming:**
  - `UpperCamelCase` for classes, interfaces, types, enums, and decorators. Never prefix interfaces with `I` (use `PaymentResponse`, not `IPaymentResponse`).
  - `lowerCamelCase` for variables, parameters, functions, methods, and properties.
  - `CONSTANT_CASE` for global constants and enum values.
- **Types & Exports:**
  - Prefer `const` over `let`; never use `var`.
  - Never use `any`; use `unknown` or explicit interfaces/types.
  - Use named exports (`export class ...`); avoid `export default`.
  - Use `import type` for type-only imports.
- **Comments:** Write all code comments and JSDoc in English. Focus on *why* complex logic exists.
- **CSS & HTML:** Use lowercase for tags, attributes, selectors, properties, and hex colors (`#ffffff`). Alphabetize CSS declarations within rule blocks and omit units after `0`.

---

## 2. NestJS Architecture & DTOs
- **Thin Controllers:** Keep controllers focused strictly on HTTP routing, request parsing, and response formatting. Delegate all business logic to services.
- **DTO Validation:**
  - Define incoming request shapes as classes with `class-validator` and `class-transformer` decorators (`@IsNumber()`, `@IsEmail()`, `@IsString()`, `@ValidateNested()`, `@Type()`).
  - Use definite assignment assertions (`!`) on DTO properties when `strictPropertyInitialization` is enabled (e.g., `amount!: number;`).
  - Assume global `ValidationPipe` is configured with `whitelist: true` and `forbidNonWhitelisted: true`.
  - Never pass raw `req.body` or unvalidated objects directly to services.
- **Error Handling:** Throw built-in NestJS HTTP exceptions (`BadRequestException`, `InternalServerErrorException`, etc.) rather than generic `Error` instances inside controllers and services.

---

## 3. Testing (Jest)
- **File Naming & Location:** Place unit tests next to the source files using the `*.spec.ts` suffix (e.g., `payments.service.spec.ts`). Place E2E tests in `test/*.e2e-spec.ts`.
- **Structure:** Follow the **Arrange-Act-Assert (AAA)** pattern clearly separated by blank lines.
- **Test Naming:** Use descriptive `it('should <expected behavior> when <condition>', ...)` phrasing.
- **Isolation & Mocking:**
  - Use `Test.createTestingModule` from `@nestjs/testing`.
  - Mock all external dependencies (HTTP clients, databases, YooKassa API calls). Never make real network requests in unit or E2E tests.
  - Reset mocks between tests (`jest.clearAllMocks()` in `beforeEach`).
- **Coverage:** Always test both happy paths and error edge cases (invalid DTOs, API timeouts, 4xx/5xx responses, webhook signature/IP verification failures).

---

## 4. YooKassa API & Payment Security
- **Idempotency:** Always send a unique UUIDv4 in the `Idempotency-Key` HTTP header for every payment creation, capture, or refund request to YooKassa.
- **Monetary Precision:** Format all monetary amounts as strings with exactly two decimal places (e.g., `'100.00'`) when communicating with the YooKassa REST API (`amount: { value: amount.toFixed(2), currency: 'RUB' }`). Never rely on raw floating-point numbers in API payloads.
- **Secrets Management:** Never hardcode `SHOP_ID`, `SECRET_KEY`, or `DEFAULT_VAT_CODE`. Read them via NestJS `ConfigService` or validated environment variables. Never log secret keys or full payment tokens.
- **Webhooks & Status Verification:**
  - Never trust client-side redirects (`/payment/complete`) to fulfill orders or update payment statuses in the database.
  - Rely exclusively on YooKassa webhook notifications (`payment.succeeded`, `payment.canceled`) and verify payment state directly via `GET /v3/payments/{payment_id}` before updating order status.
  - Ensure webhook endpoints are idempotent (handle duplicate notifications gracefully without double-crediting).
- **Frontend Widget UX:** Validate form inputs on the client side and disable submit buttons while generating `confirmation_token` to prevent duplicate widget renders.
