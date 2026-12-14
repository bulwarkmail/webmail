/**
 * On a message whose read receipt may have gone out: its answer was lost.
 * Kept on the message, so a reload, another tab and another device see it
 * too and send no second receipt by themselves. Never $mdnsent for a receipt
 * whose delivery is unknown: that would also stop the user sending one.
 * The write that sets $mdnsent takes it off (use-read-receipt).
 */
export const MDN_UNCONFIRMED_KEYWORD = '$bulwark-mdn-unconfirmed';
