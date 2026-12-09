import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_LIBRARY,
  EMPTY_LIBRARY,
  validateArtwork,
  pickArtwork,
  newArtwork,
  ART_RULES,
} from "../src/backgrounds.js";

test("artwork below the minimum size or with an extreme shape is rejected", () => {
  assert.deepEqual(validateArtwork({ width: 1080, height: 1920 }), {
    width: 1080,
    height: 1920,
    aspect: 0.5625,
  });
  assert.throws(
    () => validateArtwork({ width: 640, height: 1200, name: "strip.jpg" }),
    /at least 800/,
  );
  assert.throws(
    () => validateArtwork({ width: 2400, height: 900 }),
    /too wide/,
  );
  assert.throws(
    () => validateArtwork({ width: 900, height: 2400 }),
    /too tall/,
  );
  assert.throws(
    () => validateArtwork({ width: 0, height: 0 }),
    /not an image/,
  );
  assert.throws(
    () =>
      validateArtwork({
        width: 1200,
        height: 1600,
        bytes: ART_RULES.maxBytes + 1,
      }),
    /under 12 MB/,
  );
});

test("rotation picks from the chosen set and avoids repeating the last image", () => {
  const a = newArtwork({ dataUrl: "data:a", width: 1000, height: 1600, name: "A" });
  const b = newArtwork({ dataUrl: "data:b", width: 1000, height: 1600, name: "B" });
  const library = {
    images: [a, b],
    home: a.id,
    reader: null,
    rotate: false,
  };
  assert.equal(pickArtwork(library, "home").id, a.id);
  // The reading room has no artwork of its own yet, so it stays plain.
  assert.equal(pickArtwork(library, "reader"), null);
  const both = { ...library, reader: a.id };
  assert.equal(pickArtwork(both, "reader").id, a.id);
  const rotating = { ...both, rotate: true };
  assert.equal(pickArtwork(rotating, "home", a.id).id, b.id);
  const picks = new Set();
  for (let i = 0; i < 40; i++)
    picks.add(pickArtwork(rotating, "reader", null).id);
  assert.deepEqual([...picks].sort(), [a.id, b.id].sort());
  assert.equal(pickArtwork({ images: [] }, "home"), null);

  // Built-in artwork joins the pool: a surface can point at a shipped picture
  // that is not in the reader's own image list, and rotation can walk both.
  const builtin = { id: "builtin-desk-oak", name: "Dark oak desk" };
  const uploaded = { id: "art-upload" };
  const pool = [builtin, uploaded];
  assert.equal(
    pickArtwork({ images: [], reader: builtin.id }, "reader", null, pool).id,
    builtin.id,
  );
  const rotatingPool = { images: [], reader: builtin.id, rotate: true };
  const seen = new Set();
  for (let i = 0; i < 40; i++)
    seen.add(pickArtwork(rotatingPool, "reader", null, pool).id);
  assert.deepEqual([...seen].sort(), [builtin.id, uploaded.id].sort());
});

test("a fresh install gets the built-in reading rooms, a refused one keeps null", () => {
  // DEFAULT_LIBRARY is a default, not a preference: it only stands in when the
  // library has never been written. It points at the candlelit stacks in the
  // library and the oak desk in the reading room, both shipped with the app.
  assert.equal(DEFAULT_LIBRARY.home, "builtin-candles");
  assert.equal(DEFAULT_LIBRARY.reader, "builtin-desk-oak");
  assert.deepEqual(
    new Set(Object.keys(DEFAULT_LIBRARY)),
    new Set(Object.keys(EMPTY_LIBRARY)),
    "a default library must have exactly the shape of a stored one",
  );
  assert.deepEqual(DEFAULT_LIBRARY.images, []);
  assert.equal(DEFAULT_LIBRARY.rotate, false);
  const home = { id: "builtin-candles" },
    reader = { id: "builtin-desk-oak" };
  assert.equal(
    pickArtwork(DEFAULT_LIBRARY, "home", null, [home, reader]).id,
    "builtin-candles",
  );
  assert.equal(
    pickArtwork(DEFAULT_LIBRARY, "reader", null, [home, reader]).id,
    "builtin-desk-oak",
  );
  // "No background" is stored as nulls, and a stored null must survive: the
  // built-in rooms are only reachable through an undefined library.
  const refused = { ...EMPTY_LIBRARY };
  assert.equal(pickArtwork(refused, "home", null, [home]), null);
  assert.equal(pickArtwork({ ...refused, home: null }, "reader", null, [reader]), null);
});
