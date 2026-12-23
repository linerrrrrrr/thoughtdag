// Keep auxiliary whiteboards separate from the canonical graph and its undo stack.
export const boardKey = (projectId: string) => 'thoughtdag:edgeless:v1:' + projectId;
