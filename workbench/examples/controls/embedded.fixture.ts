// Only the embedded-host switch specimen has a parent playing the role of the host.
export const IN_HARNESS = new URLSearchParams(location.search).get('wb-example') === 'HarnessViewSwitch';
export const IN_HARNESS_FRAME = IN_HARNESS && window.parent !== window;
