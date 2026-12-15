// A fixed pixel grid keeps the skyline and the ship aligned across display sizes.
(() => {
  const canvas = document.querySelector("#port");
  const ctx = canvas.getContext("2d");
  let seed = 301;
  const pick = (n) => (seed = (seed * 16807) % 2147483647) % n;
  const box = (x, y, w, h, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(Math.round(x), Math.round(y), w, h);
  };
  function line(x, y, X, Y, color, width = 1) {
    const n = Math.max(Math.abs(X - x), Math.abs(Y - y));
    for (let i = 0; i <= n; i++)
      box(x + ((X - x) * i) / n, y + ((Y - y) * i) / n, width, width, color);
  }
  const dark = "#0a234a",
    navy = "#133875",
    blue = "#205bb8",
    white = "#fffef8",
    ice = "#b5d9f1",
    sky = "#81b8eb",
    red = "#ff643b";
  function cloud(x, y, w) {
    for (const [dx, dy, k] of [
      [0, 0, 1],
      [0.14, -3, 0.68],
      [0.24, -6, 0.44],
      [0.38, -9, 0.26],
      [0.46, -12, 0.13],
      [0.76, -3, 0.12],
    ]) {
      box(x + dx * w, y + dy, Math.floor(k * w), 3, white);
    }
    box(x - 5, y + 2, 9, 1, white);
    box(x + w + 4, y + 2, 7, 1, white);
  }
  cloud(297, 73, 58);
  cloud(375, 43, 68);
  cloud(526, 73, 107);
  cloud(485, 18, 34);
  cloud(288, 170, 52);
  for (const [x, y] of [
    [339, 106],
    [360, 87],
    [367, 100],
    [449, 75],
    [465, 66],
    [607, 31],
  ]) {
    line(x - 4, y - 1, x, y + 1, navy);
    line(x, y + 1, x + 3, y - 2, navy);
  }
  // The distant waterfront.
  for (let x = 0; x < 640; x += 5) {
    const h = 3 + pick(6) + (x < 30 || x > 285 ? pick(13) : 0);
    box(x, 219 - h, 7, h, "#c1dfef");
  }
  function tower(x, y, w, c) {
    box(x, y, w, 219 - y, c);
    box(x + 2, y - 2, w - 4, 2, c);
    if (pick(2)) box(x + 3, y - 7, 1, 7, c);
    for (let j = y + 2; j < 216; j += 4)
      for (let i = x + 2; i < x + w - 1; i += 3)
        if (pick(3)) box(i, j, 1, 2, "#d4ecfa");
  }
  function crane(x, y, k, body, shade) {
    const r = (dx, dy, w, h, c = body) =>
      box(x + dx * k, y + dy * k, w * k, h * k, c);
    const l = (a, b, d, e, c = body, w = 1) =>
      line(x + a * k, y + b * k, x + d * k, y + e * k, c, w * k);
    l(-34, 21, 0, 0);
    l(-13, 21, 0, 0);
    l(0, 0, 14, 21);
    r(-2, 0, 4, 21);
    r(-3, -1, 6, 2);
    r(-1, -4, 1, 3);
    r(-39, 21, 56, 2);
    r(-35, 23, 50, 1, shade);
    r(12, 18, 5, 5);
    r(-7, 18, 14, 3);
    r(-3, 17, 5, 1);
    r(-5, 24, 10, 3);
    r(-2, 27, 4, 17);
    l(-1, 39, -7, 59, body, 2);
    l(0, 39, 7, 59, body, 2);
    r(-5, 44, 10, 2);
    r(-9, 59, 6, 2);
    r(5, 59, 6, 2);
    r(-26, 24, 1, 10);
    r(-23, 24, 1, 10);
    r(-27, 34, 6, 1);
    r(-25, 35, 2, 2);
    for (let a = -33; a < 10; a += 6) r(a, 20, 1, 1);
    box(x - 5 * k, y + 61 * k, 10 * k, Math.max(0, 218 - y - 61 * k), body);
  }
  for (const [x, y, w] of [
    [0, 189, 9],
    [12, 194, 12],
    [31, 199, 16],
    [282, 188, 10],
    [297, 181, 11],
    [312, 197, 18],
    [602, 177, 12],
    [615, 168, 9],
    [627, 188, 14],
  ])
    tower(x, y, w, "#96c4e7");
  crane(12, 154, 1, "#9ac8ea", "#78b1df");
  crane(335, 135, 1, "#8ebde4", "#77aeda");
  crane(614, 87, 2, "#7eafe0", "#568ec9");
  for (let x = 0; x < 640; x += 10) {
    const h = pick(5) + 2;
    box(x, 218 - h, 11, h, "#79b2da");
    if (!pick(4)) box(x, 216 - h, 8, 2, "#96c6e4");
  }
  box(0, 218, 640, 2, "#548dc7");
  for (const [y, h, c] of [
    [220, 5, "#8bdaed"],
    [225, 9, "#65c9ed"],
    [234, 11, "#45aeed"],
    [245, 14, "#3193e7"],
    [259, 23, "#2678d9"],
  ])
    box(0, y, 640, h, c);
  for (let i = 0; i < 850; i++) {
    const y = 220 + pick(62),
      x = pick(640);
    const c =
      y < 234
        ? ["#9eecf8", "#d6fcff", "#4cb2dc"]
        : y < 252
          ? ["#79cff3", "#278ae2", "#50bbf3"]
          : ["#2280da", "#489def", "#2264c3"];
    box(x, y, 2 + pick(15), 1 + pick(2), c[pick(3)]);
  }
  for (let i = 0; i < 240; i++) {
    const y = 232 + pick(41),
      x = 365 + pick(215);
    box(
      x,
      y,
      pick(20) + 1,
      1 + pick(3),
      y < 242 ? "#16477f" : y < 254 ? "#1b64b3" : "#236ccd",
    );
  }
  // Ship superstructure, aerials and navigation lights.
  function rail(x, y, w) {
    box(x, y, w, 1, dark);
    for (let i = 0; i < w; i += 4) box(x + i, y, 1, 4, dark);
  }
  box(539, 106, 29, 95, dark);
  box(541, 108, 24, 88, white);
  box(557, 108, 8, 88, "#9fc4ed");
  box(546, 86, 2, 24, dark);
  box(556, 73, 2, 33, dark);
  box(549, 85, 16, 2, dark);
  box(552, 78, 10, 1, dark);
  box(556, 70, 2, 3, red);
  box(561, 93, 2, 12, dark);
  box(543, 93, 7, 2, navy);
  box(557, 78, 10, 5, red);
  box(566, 79, 4, 5, "#ff8957");
  line(557, 87, 577, 183, navy);
  line(557, 85, 531, 137, navy);
  for (let j = 0; j < 5; j++) {
    const y = 112 + j * 14;
    box(532, y, 40, 3, dark);
    box(533, y, 37, 1, white);
    box(535, y + 3, 34, 11, dark);
    box(537, y + 3, 30, 10, ice);
    box(537, y + 3, 20, 10, white);
    for (let k = 0; k < 6; k++) box(538 + k * 5, y + 5, 3, j ? 3 : 5, navy);
    box(557, y + 3, 1, 10, sky);
  }
  rail(531, 108, 42);
  box(531, 105, 43, 4, dark);
  box(532, 105, 40, 2, white);
  box(572, 143, 13, 52, dark);
  box(574, 149, 9, 43, red);
  box(574, 157, 9, 5, white);
  box(581, 149, 2, 42, "#ab392e");
  for (let i = 0; i < 3; i++) box(574, 145 + i * 2, 9, 1, blue);
  const palettes = [
    ["#4589ff", "#185be2", "#0c3d9e"],
    ["#ff9462", "#ff6637", "#c74022"],
    ["#faffff", "#dbe9ef", "#91adcb"],
    ["#78e5df", "#22bfbf", "#108391"],
    ["#689fe6", "#356ab9", "#224686"],
  ];
  function cargo(x, y, n) {
    const [light, main, shadow] = palettes[n];
    box(x, y, 32, 17, dark);
    box(x + 1, y + 1, 30, 15, main);
    box(x + 1, y + 1, 30, 2, light);
    box(x + 1, y + 14, 30, 2, shadow);
    for (let i = 3; i < 30; i += 4) {
      box(x + i, y + 4, 1, 9, shadow);
      box(x + i + 1, y + 4, 1, 9, light);
    }
    box(x + 25, y + 3, 4, 2, light);
  }
  const columns = [
    [0, 2],
    [2, 3, 0],
    [1, 4, 2, 1],
    [4, 1, 3, 0],
    [0, 2, 0, 2, 0],
    [3, 0, 1, 3, 2],
  ];
  columns.forEach((stack, i) =>
    stack.forEach((n, j) => cargo(345 + i * 31, 178 - j * 16, n)),
  );
  cargo(530, 178, 0);
  cargo(561, 178, 1);
  // Bow, deck and waterline.
  box(326, 157, 2, 33, dark);
  box(323, 158, 8, 1, dark);
  box(326, 154, 2, 3, red);
  line(327, 159, 348, 190, dark);
  rail(316, 183, 31);
  rail(347, 190, 184);
  rail(531, 190, 67);
  for (let j = 0; j < 46; j++) {
    const x =
      312 + Math.floor(j / 2) * 2 + (j > 30 ? Math.floor((j - 30) / 2) * 2 : 0);
    const end = 601 - (j > 25 ? Math.floor((j - 25) / 2) * 2 : 0);
    const c =
      j < 3 || j > 42
        ? dark
        : j < 6
          ? "#4076c0"
          : j < 11
            ? navy
            : j < 31
              ? "#122f63"
              : j < 34
                ? dark
                : j < 41
                  ? red
                  : "#c54430";
    box(x, 187 + j, end - x, 1, c);
    if (j > 5 && j < 31) box(x + 3, 187 + j, 11, 1, blue);
    if (j > 10 && j < 31) box(end - 41, 187 + j, 39, 1, dark);
  }
  box(349, 187, 252, 7, "#e0f4fb");
  box(347, 188, 183, 6, palettes[0][2]);
  for (let i = 0; i < 8; i++)
    box(348 + i * 31, 188, 30, 6, palettes[[0, 2, 1, 4, 0, 3, 0, 1][i]][1]);
  rail(346, 190, 253);
  box(315, 187, 33, 2, dark);
  box(346, 187, 2, 8, dark);
  box(348, 194, 253, 2, dark);
  box(352, 196, 247, 2, sky);
  for (let i = 0; i < 14; i++) box(424 + i * 10, 204, 5, 2, "#648ec7");
  for (const x of [363, 376, 389]) {
    box(x, 201, 7, 5, dark);
    box(x + 1, 201, 4, 2, white);
  }
  box(538, 214, 32, 1, "#325283");
  for (let i = 0; i < 4; i++) box(578, 202 + i * 3, 6, 1, ice);
  for (let i = 0; i < 110; i++) {
    const x = 331 + pick(271),
      y = 231 + pick(6);
    box(x, y, 2 + pick(9), 1, pick(3) ? "#b0f4ff" : white);
  }
  for (let i = 0; i < 48; i++)
    box(329 + pick(33), 225 + pick(9), 1 + pick(6), 1, white);
  for (let i = 0; i < 105; i++)
    box(pick(640), 235 + pick(47), 2 + pick(9), 1, pick(4) ? "#79cef3" : white);
})();
