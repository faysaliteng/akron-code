// Whether a team run may bring up the Environment pane (its Team section).
// Only when the side pane is closed or already on Environment: a pane the user
// opened (the chat's terminals, where the team shows too, Files, a Browser)
// stays where it is (item 81 F5: the Terminal turned into Environment on send).
export function teamPaneShouldOpen(paneType) {
  return !paneType || paneType === 'env';
}
