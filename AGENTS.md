# Project Rules & Code Style

## Tech Stack
- **Backend:** NestJS, TypeScript, Express
- **Frontend (inline/templates):** Vanilla JS (ES2022+), HTML5, CSS3

## General Conventions
- Write all code comments, commit messages, and documentation in English.
- Keep controllers thin; move business logic into dedicated services.
- Validate all inputs on both client and server sides.
- Disable submit buttons during asynchronous requests to prevent duplicate submissions.

## Formatting & Style (Google Style Guide)

### TypeScript & JavaScript (Google TS/JS Style Guide)
- **Indentation:** 2 spaces (no tabs).
- **Quotes:** Single quotes (`'`) for strings; template literals for interpolation.
- **Semicolons:** Always use semicolons (`;`).
- **Line Length:** Maximum 80–100 characters per line.
- **Naming:**
  - `UpperCamelCase` for classes, interfaces, types, enums, and decorators.
  - `lowerCamelCase` for variables, functions, methods, and properties.
  - `CONSTANT_CASE` for global constants and enum values.
- **Types:**
  - Rely on type inference for trivially typed variables; explicitly type function parameters and return types where clarity is needed.
  - Never use `any`; prefer `unknown` or specific interfaces/types.
  - Use `interface` for object shapes and `type` for unions/intersections.
  - Prefer `readonly` properties and `const` assertions where applicable.
- **Imports & Exports:**
  - Use named exports (`export class ...`); avoid `export default`.
  - Group imports: external libraries first, then internal modules. Use `import type` for type-only imports.
- **Control Flow:** Always use braces `{}` for `if`, `else`, `for`, and `while` blocks, even for single-line statements.

### HTML & CSS (Google HTML/CSS Style Guide)
- **Indentation:** 2 spaces (no tabs).
- **Case:** Use lowercase for all HTML tags, attributes, CSS selectors, properties, and hex color values (`#ffffff`).
- **Quotes:** Double quotes (`"`) for HTML attributes; single quotes (`'`) in CSS.
- **CSS Formatting:**
  - Alphabetize CSS declarations within a rule block.
  - Always end every CSS declaration with a semicolon (`;`).
  - Put a space after `:` in property declarations (`color: #18212b;`), and a space before `{` in rule sets.
  - Omit units after `0` values (`margin: 0;`, `border: 0;`).
- **HTML Formatting:**
  - Omit optional closing tags only if consistent, or always close tags cleanly for readability.
  - Separate logical sections with blank lines.
