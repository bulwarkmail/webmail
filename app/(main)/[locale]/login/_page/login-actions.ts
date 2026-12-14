"use client";

import { createLoginSuggestionActions } from "./login-suggestion-actions";
import { createLoginProviderActions } from "./login-provider-actions";
import { createLoginBrowserSignInActions } from "./login-browser-sign-in-actions";
import { createLoginSubmitActions } from "./login-submit-actions";
import type { LoginPage } from "./use-login-page";

/**
 * The page's handlers, built in render after its early returns, in this order:
 * building them sets the refs the SSO triggers start them through.
 */
export function createLoginActions(page: LoginPage) {
  const suggestionActions = createLoginSuggestionActions(page);
  const providerActions = createLoginProviderActions(page);
  const browserSignInActions = createLoginBrowserSignInActions({ ...page, ...suggestionActions });
  const submitActions = createLoginSubmitActions({ ...page, ...suggestionActions, ...providerActions });
  return { ...suggestionActions, ...providerActions, ...browserSignInActions, ...submitActions };
}

export type LoginActions = ReturnType<typeof createLoginActions>;

/** What the page's parts are drawn from. */
export interface LoginParts {
  page: LoginPage;
  actions: LoginActions;
}
