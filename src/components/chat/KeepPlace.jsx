import React from 'react';

/**
 * A long chat opens with its last messages, and the earlier ones come in above them (hooks/useChatTail.js). The line somebody
 * looks at stays where it is meanwhile. The web view of macOS says that it does this by itself and lost up to 76,000 pixels:
 * the chat stood somewhere in its middle a few seconds after it was opened (measured 28 Dec 2026). So it is done here, for
 * every system alike, and the web view's own way rests as long.
 */
export class KeepPlace extends React.Component {
  getSnapshotBeforeUpdate(prev) {
    const el = this.props.box.current;
    return el && el.clientHeight && prev.chat === this.props.chat && this.props.from < prev.from ? el.scrollHeight - el.scrollTop : null;
  }

  componentDidUpdate(_prev, _state, below) {
    if (below === null) return;
    const el = this.props.box.current; if (!el) return;
    el.style.overflowAnchor = 'none'; clearTimeout(this.t); this.t = setTimeout(() => { el.style.overflowAnchor = ''; }, 500);
    const top = el.scrollHeight - below; if (Math.abs(el.scrollTop - top) > 1) el.scrollTop = top;
  }

  componentWillUnmount() { clearTimeout(this.t); }

  render() { return null; }
}
