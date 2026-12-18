## What and why

<!-- What changes for the user, and why. A few sentences are enough. -->

## Related issues

<!-- "Fixes #123". For a change that needed agreement first, link the issue where the approach was agreed. -->

## Core or plugin

<!-- For a new feature. Delete this section for fixes, translations and refactors. All four have to be true: https://bulwarkmail.org/docs/development/contributing#core-or-plugin -->

- [ ] It is a mail, calendar, contacts or files feature, or a setting an admin makes for users
- [ ] It runs on the user's mail account alone: no other service, no storage of its own
- [ ] It extends an existing view or setting, and adds no second way to do the same thing
- [ ] A plugin couldn't do it as well

## Checklist

- [ ] It needed no issue first, or the approach was agreed in the linked issue (over ~500 lines excluding locales and tests, a new runtime dependency, or security-sensitive code: [details](https://bulwarkmail.org/docs/development/contributing#before-you-write-code))
- [ ] `npm run typecheck && npm run lint && npx vitest run` pass, and new logic has tests
- [ ] New user-facing text goes through translations
- [ ] Works in Bulwark Lite, or is hidden there
- [ ] UI changes checked at phone width and in the light and dark theme
- [ ] Documentation updated in the [website repository](https://github.com/bulwarkmail/website/tree/main/docs), or not needed

## Screenshots

<!-- For UI changes: desktop and phone width. -->
