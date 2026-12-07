// The listeners who supported Cadenza, as Settings › About lists them (views/About.tsx). Add one per line, in the order
// they came; `note` is optional (a line of their own, shown small beside the name). Nobody yet.
export interface Sponsor {
  name: string;
  note?: string;
}

export const SPONSORS: readonly Sponsor[] = [];
