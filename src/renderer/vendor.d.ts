declare module '*/foliate-js/view.js' {
  export function makeBook(file: File | string): Promise<unknown>
}
declare module 'hyphenopoly' {
  const H: { supportedLanguages: string[]; config(c: Record<string, unknown>): Map<string, unknown> }
  export default H
}
