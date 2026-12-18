// A reader banner frame, 40 px, the same on every message, and a composer
// frame below the body, 32 px.
var React = require('react');
function Banner(props) {
  return React.createElement('div', { style: { height: '40px' }, 'data-guard-banner': (props.email && props.email.id) || '' }, 'Guard banner');
}
function ComposerLine() {
  return React.createElement('div', { style: { height: '32px' } }, 'Guard composer line');
}
exports.slots = {
  'email-banner': { component: Banner, placeholderHeight: 40 },
  'composer-below-body': { component: ComposerLine, placeholderHeight: 32 },
};
exports.activate = function activate() {};
