"use client";

import type { LoginPage } from "./use-login-page";

/** The address field and its saved addresses: typing, picking, removing and the keys of the list. */
export function createLoginSuggestionActions(page: LoginPage) {
  const { filteredSuggestions, formData, justRemovedSuggestion, justSelectedSuggestion, savedUsernames, selectedSuggestionIndex, setEmailNeeded, setFilteredSuggestions, setFormData, setSavedUsernames, setSelectedSuggestionIndex, setShowSuggestions, showSuggestions } = page;
  const saveUsername = (username: string) => {
    const saved = localStorage.getItem("webmail_usernames");
    let usernames: string[] = [];

    if (saved) {
      try {
        usernames = JSON.parse(saved);
      } catch {
        console.error("Failed to parse saved usernames");
      }
    }

    if (!usernames.includes(username)) {
      usernames = [username, ...usernames].slice(0, 5);
      localStorage.setItem("webmail_usernames", JSON.stringify(usernames));
      setSavedUsernames(usernames);
    }
  };

  const removeUsername = (username: string, e?: React.SyntheticEvent) => {
    e?.stopPropagation();
    justRemovedSuggestion.current = true;
    const updated = savedUsernames.filter(u => u !== username);
    localStorage.setItem("webmail_usernames", JSON.stringify(updated));
    setSavedUsernames(updated);
    const remaining = updated.filter(u =>
      u.toLowerCase().includes(formData.username.toLowerCase())
    );
    setFilteredSuggestions(remaining);
    if (remaining.length === 0) setShowSuggestions(false);
    setSelectedSuggestionIndex(prev => Math.min(prev, remaining.length - 1));
  };

  const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, username: e.target.value });
    setEmailNeeded(false);
  };

  // On a click, not on focus: the field has the focus from the start, and gets
  // it again whenever the window does, so the list would open over the password
  // field unasked. Typing and ArrowDown open it too.
  const handleUsernameClick = () => {
    if (savedUsernames.length > 0 && formData.username === "") {
      setFilteredSuggestions(savedUsernames);
      setShowSuggestions(true);
    } else if (filteredSuggestions.length > 0) {
      setShowSuggestions(true);
    }
  };

  const selectSuggestion = (username: string) => {
    justSelectedSuggestion.current = true;
    setFormData({ ...formData, username });
    setShowSuggestions(false);
    document.getElementById("password")?.focus();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    // Down arrow opens the recent accounts, as in any combobox.
    if (!showSuggestions && e.key === "ArrowDown") {
      const candidates = formData.username === ""
        ? savedUsernames
        : savedUsernames.filter(u => u.toLowerCase().includes(formData.username.toLowerCase()));
      if (candidates.length > 0) {
        e.preventDefault();
        setFilteredSuggestions(candidates);
        setShowSuggestions(true);
        setSelectedSuggestionIndex(0);
      }
      return;
    }
    if (!showSuggestions || filteredSuggestions.length === 0) return;

    // Delete on a highlighted account takes it off the list, like the
    // browser's own autofill. Without a highlight it edits the text.
    if ((e.key === "Delete" || (e.key === "Backspace" && e.shiftKey)) && selectedSuggestionIndex >= 0) {
      e.preventDefault();
      removeUsername(filteredSuggestions[selectedSuggestionIndex]);
      return;
    }

    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedSuggestionIndex(prev =>
        prev < filteredSuggestions.length - 1 ? prev + 1 : prev
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedSuggestionIndex(prev => prev > 0 ? prev - 1 : -1);
    } else if (e.key === "Enter" && selectedSuggestionIndex >= 0) {
      e.preventDefault();
      selectSuggestion(filteredSuggestions[selectedSuggestionIndex]);
    } else if (e.key === "Escape") {
      setShowSuggestions(false);
      setSelectedSuggestionIndex(-1);
    }
  };
  return { saveUsername, removeUsername, handleUsernameChange, handleUsernameClick, selectSuggestion, handleKeyDown };
}

export type LoginSuggestionActions = ReturnType<typeof createLoginSuggestionActions>;
