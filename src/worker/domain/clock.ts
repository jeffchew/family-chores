// Wall-clock helper for Worker code. Permanent.
//
// Why a leaf module in `domain/`: routes, middleware, and services all need UTC epoch seconds.
// Keeping `nowSeconds` here avoids services depending back on `middleware.ts`.

/** Current time as UTC epoch seconds, the unit used for every timestamp in the database. */
export const nowSeconds = () => Math.floor(Date.now() / 1000);
