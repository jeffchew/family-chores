// Lets a test import a source file as text with `?raw` (a Vite feature). Type checking only.
// Used by tests/goalPlanner.test.ts to check that the Worker and web planner copies stay identical.
declare module '*?raw' {
  const text: string;
  export default text;
}
