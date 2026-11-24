import { defineMiddleware } from "astro:middleware";

/**
 * Every locale route is declared explicitly. Dev runs Astro's i18n routing in manual mode so a
 * default-locale prefix such as `/zh/docs/` is served; manual mode requires this file, and the
 * chain itself has nothing to add.
 */
export const onRequest = defineMiddleware((_context, next) => next());
