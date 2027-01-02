import { useRef } from 'react';

/**
 * A list that opens or shifts under a resting mouse gets "enter" and "move" events although nobody has moved it. The
 * row under it must not steal the choice, or Enter takes that one instead of the best match, or answers a question
 * otherwise than it stands there. So the mouse chooses only when it is at another place than at its last event.
 */
export function createPointerMoved() {
  let last = null;
  const moved = (e) => {
    const was = last;
    last = { x: e.clientX, y: e.clientY };
    return Boolean(was) && (was.x !== e.clientX || was.y !== e.clientY);
  };
  moved.forget = () => { last = null; };
  return moved;
}

/** `opened`: something that is another one each time the list opens; where the mouse was before then does not count. */
export function usePointerMoved(opened) {
  const ref = useRef(null);
  const key = useRef(opened);
  if (!ref.current) ref.current = createPointerMoved();
  if (key.current !== opened) { key.current = opened; ref.current.forget(); }
  return ref.current;
}
