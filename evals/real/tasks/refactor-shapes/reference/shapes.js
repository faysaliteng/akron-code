'use strict';
// Area, perimeter and a short description of simple shapes, looked up in a
// registry: adding a shape is one registerShape call.

function checkTriangle({ a, b, c }) {
  if (a + b <= c || a + c <= b || b + c <= a) throw new RangeError(`not a triangle: ${a}/${b}/${c}`);
}

const shapes = {
  circle: {
    area: (s) => Math.PI * s.r * s.r,
    perimeter: (s) => 2 * Math.PI * s.r,
    describe: (s) => `circle r=${s.r}`,
  },
  rect: {
    area: (s) => s.w * s.h,
    perimeter: (s) => 2 * (s.w + s.h),
    describe: (s) => `rect ${s.w}x${s.h}`,
  },
  square: {
    area: (s) => s.side * s.side,
    perimeter: (s) => 4 * s.side,
    describe: (s) => `square ${s.side}`,
  },
  triangle: {
    area: (s) => {
      checkTriangle(s);
      const { a, b, c } = s;
      const p = (a + b + c) / 2;
      return Math.sqrt(p * (p - a) * (p - b) * (p - c));
    },
    perimeter: (s) => {
      checkTriangle(s);
      return s.a + s.b + s.c;
    },
    describe: (s) => `triangle ${s.a}/${s.b}/${s.c}`,
  },
};

const METHODS = ['area', 'perimeter', 'describe'];

function registerShape(type, impl) {
  if (!impl || METHODS.some((m) => typeof impl[m] !== 'function')) {
    throw new TypeError(`shape ${type} needs area, perimeter and describe functions`);
  }
  shapes[type] = impl;
}

// Own properties only, so "toString" or "constructor" are unknown shapes too.
function implFor(shape) {
  if (!Object.prototype.hasOwnProperty.call(shapes, shape.type)) throw new TypeError(`unknown shape: ${shape.type}`);
  return shapes[shape.type];
}

const area = (shape) => implFor(shape).area(shape);
const perimeter = (shape) => implFor(shape).perimeter(shape);
const describe = (shape) => implFor(shape).describe(shape);

// For display: numbers rounded to 2 decimals.
function summary(shape) {
  return `${describe(shape)}: area ${area(shape).toFixed(2)}, perimeter ${perimeter(shape).toFixed(2)}`;
}

function totalArea(list) {
  return list.reduce((sum, shape) => sum + area(shape), 0);
}

module.exports = { shapes, registerShape, area, perimeter, describe, summary, totalArea };
