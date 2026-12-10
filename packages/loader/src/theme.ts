// Role -> colour map for the demo page. Every role has a distinct colour, so the
// exactness check can compare computed colours and still mean role parity.
export const ROLE_COLORS: readonly string[] = [
  "rgb(212, 212, 212)", // 0 default
  "rgb(106, 153, 85)",  // 1 comment
  "rgb(206, 145, 120)", // 2 string
  "rgb(181, 206, 168)", // 3 number
  "rgb(79, 193, 255)",  // 4 constant
  "rgb(212, 160, 212)", // 5 operator
  "rgb(86, 156, 214)",  // 6 keyword, storage
  "rgb(220, 220, 170)", // 7 function
  "rgb(78, 201, 176)",  // 8 type
  "rgb(156, 220, 254)", // 9 variable, entity, support
  "rgb(150, 150, 150)", // 10 punctuation
];
/** The palette as plain class rules: .rN in static blocks, .lw-rN in the editor. `scope` raises them above ED's default palette (a base theme). */
export const roleCss = (scope = ""): string => {
  const s = scope === "" ? "" : `${scope} `;
  return `${s}.lw-static{color:${ROLE_COLORS[0]}}` + ROLE_COLORS.slice(1).map((c, i) => `${s}.r${i + 1},${s}.lw-r${i + 1}{color:${c}}`).join("");
};
