"use client";

import { useEffect } from "react";
import { useOutsidePress } from "@/hooks/use-dismiss";
import type { LoginServerState } from "./use-login-server-state";
import type { LoginFormState } from "./use-login-form-state";

/** The saved addresses under the address field, filtered as the user types. */
export function useLoginSuggestions(page: LoginServerState & LoginFormState) {
  const { formData, inputRef, justRemovedSuggestion, justSelectedSuggestion, savedUsernames, serverUrl, setFilteredSuggestions, setSelectedSuggestionIndex, setShowSuggestions, suggestionsRef } = page;
  useEffect(() => {
    if (!serverUrl) return;
    if (justSelectedSuggestion.current) {
      justSelectedSuggestion.current = false;
      return;
    }
    if (justRemovedSuggestion.current) {
      justRemovedSuggestion.current = false;
      return;
    }

    if (formData.username && savedUsernames.length > 0) {
      const filtered = savedUsernames.filter(username =>
        username.toLowerCase().includes(formData.username.toLowerCase())
      );
      setFilteredSuggestions(filtered);
      setShowSuggestions(filtered.length > 0);
    } else if (formData.username === "" && savedUsernames.length > 0) {
      setFilteredSuggestions(savedUsernames);
      setShowSuggestions(false);
    } else {
      setShowSuggestions(false);
    }
    setSelectedSuggestionIndex(-1);
  }, [formData.username, savedUsernames, serverUrl, justRemovedSuggestion, justSelectedSuggestion, setFilteredSuggestions, setSelectedSuggestionIndex, setShowSuggestions]);

  useOutsidePress(!!serverUrl, [suggestionsRef, inputRef], () => {
    // Only while the list is drawn: a press with it gone changes nothing.
    if (suggestionsRef.current && inputRef.current) setShowSuggestions(false);
  });
  return {  };
}

export type LoginSuggestions = ReturnType<typeof useLoginSuggestions>;
