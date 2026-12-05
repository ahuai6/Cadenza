/** A stable pseudo-random number in [0, 1) for a seed: the same seed places the same thing on every visit. */
export const rnd = (s: number) => {
  const x = Math.sin(s * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
};
