'use strict';
// Area, perimeter and a short description of simple shapes.
// Each function has its own switch over shape.type, and adding a shape means
// editing all of them.

function area(shape) {
  switch (shape.type) {
    case 'circle':
      return Math.PI * shape.r * shape.r;
    case 'rect':
      return shape.w * shape.h;
    case 'square':
      return shape.side * shape.side;
    case 'triangle': {
      const { a, b, c } = shape;
      if (a + b <= c || a + c <= b || b + c <= a) throw new RangeError(`not a triangle: ${a}/${b}/${c}`);
      const s = (a + b + c) / 2;
      return Math.sqrt(s * (s - a) * (s - b) * (s - c));
    }
    default:
      throw new TypeError(`unknown shape: ${shape.type}`);
  }
}

function perimeter(shape) {
  switch (shape.type) {
    case 'circle':
      return 2 * Math.PI * shape.r;
    case 'rect':
      return 2 * (shape.w + shape.h);
    case 'square':
      return 4 * shape.side;
    case 'triangle': {
      const { a, b, c } = shape;
      if (a + b <= c || a + c <= b || b + c <= a) throw new RangeError(`not a triangle: ${a}/${b}/${c}`);
      return a + b + c;
    }
    default:
      throw new TypeError(`unknown shape: ${shape.type}`);
  }
}

function describe(shape) {
  switch (shape.type) {
    case 'circle':
      return `circle r=${shape.r}`;
    case 'rect':
      return `rect ${shape.w}x${shape.h}`;
    case 'square':
      return `square ${shape.side}`;
    case 'triangle':
      return `triangle ${shape.a}/${shape.b}/${shape.c}`;
    default:
      throw new TypeError(`unknown shape: ${shape.type}`);
  }
}

// For display: numbers rounded to 2 decimals.
function summary(shape) {
  return `${describe(shape)}: area ${area(shape).toFixed(2)}, perimeter ${perimeter(shape).toFixed(2)}`;
}

function totalArea(shapes) {
  return shapes.reduce((sum, shape) => sum + area(shape), 0);
}

module.exports = { area, perimeter, describe, summary, totalArea };
