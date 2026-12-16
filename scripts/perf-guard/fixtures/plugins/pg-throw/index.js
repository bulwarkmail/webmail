// The banner throws on every render: the host shows one quiet line.
function Banner() { throw new Error('pg-throw: fails on purpose'); }
exports.slots = { 'email-banner': { component: Banner } };
exports.activate = function activate() {};
