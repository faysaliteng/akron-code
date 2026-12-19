'use strict';
const { addDays, addMonths, daysBetween, weekday } = require('./dates');

// Due dates of a plan that starts on `start` and repeats every `everyDays` days.
function dueDates(start, everyDays, count) {
  return Array.from({ length: count }, (_, i) => addDays(start, i * everyDays));
}

// Monthly billing dates: the same day each month, or the month's last day when it is shorter.
function billingDates(start, count) {
  return Array.from({ length: count }, (_, i) => addMonths(start, i));
}

// Nights of a hotel stay.
function nights(checkIn, checkOut) {
  return daysBetween(checkIn, checkOut);
}

// The date itself if it is Monday to Friday, else the following Monday.
function nextWorkday(s) {
  let d = s;
  while (weekday(d) === 0 || weekday(d) === 6) d = addDays(d, 1);
  return d;
}

module.exports = { dueDates, billingDates, nights, nextWorkday };
