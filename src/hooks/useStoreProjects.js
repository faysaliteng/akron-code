import { useState, useEffect, useRef, useCallback } from 'react';
import { projectForDir, newChatPlan } from '../utils/projectSystem.js';

// Item 58: the projects from the Projects page (electron/projects-store.js), kept in App.
// They show in the sidebar even with no chats yet; hidden ones (and their chats) do not.
// Re-read whenever the panel changes. The ref is set at once on a change, so a chat opened
// right after one (a new workspace) already sees it.
export function useStoreProjects(panel) {
  const [storeProjects, setStoreProjects] = useState([]);
  const storeProjectsRef = useRef(storeProjects);
  storeProjectsRef.current = storeProjects;
  const adopt = useCallback((list) => { const l = Array.isArray(list) ? list : []; storeProjectsRef.current = l; setStoreProjects(l); }, []);
  useEffect(() => {
    let alive = true;
    const api = typeof window !== 'undefined' ? window.autobot : null;
    if (api && api.projectsList) api.projectsList().then((r) => { if (alive && r && r.ok) adopt(r.projects || []); }).catch(() => {});
    return () => { alive = false; };
  }, [panel, adopt]);
  // Item 58 (d): save the dragged order, then show it.
  const reorderStoreProjects = useCallback(async (ids) => {
    try { await window.autobot.projectsReorder(ids); const r = await window.autobot.projectsList(); if (r && r.ok) adopt(r.projects || []); } catch (_) {}
  }, [adopt]);
  // Item 58 (a): the sidebar's "New workspace…" opens the Projects page with that form open.
  const [focusWorkspace, setFocusWorkspace] = useState('');
  const clearFocusWorkspace = useCallback(() => setFocusWorkspace(''), []);
  // Stable on purpose: the Projects page reloads whenever onProjectsChanged changes.
  return { storeProjects, storeProjectsRef, onProjectsChanged: adopt, reorderStoreProjects, focusWorkspace, setFocusWorkspace, clearFocusWorkspace };
}

/**
 * Item 58 (b): a new chat in a project's folder (or one of its workspaces) starts with the
 * project's settings: model (by name, as /model does, or Auto), Swarm and permission mode.
 * Its environment variables and branch prefix apply in main (electron/project-lookup.js).
 */
export function startChatInProject(dir, projects, { setCwd, newChat, setSessionSwarmEnabled, setPermissions, saveJSON }) {
  if (dir) setCwd(dir);
  newChat();
  const plan = newChatPlan(projectForDir(dir, projects));
  if (!plan.project) return plan;
  if (plan.swarm !== null) setSessionSwarmEnabled(plan.swarm, null);
  if (plan.permissions) { setPermissions(plan.permissions); if (saveJSON) saveJSON('autobot:permissions', plan.permissions); }
  if (plan.mode || plan.modelQuery) {
    // After the draft chat is the active one, so the picker switches the new chat.
    setTimeout(() => {
      try {
        if (plan.mode) window.dispatchEvent(new CustomEvent('akron:set-mode', { detail: { mode: plan.mode } }));
        else window.dispatchEvent(new CustomEvent('akron:set-model', { detail: { query: plan.modelQuery } }));
      } catch (_) {}
    }, 60);
  }
  return plan;
}
