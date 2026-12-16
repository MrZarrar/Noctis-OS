export const ROOMS = {
  atrium: { name: "The atrium", color: 0x195669 },
  library: { name: "Library", color: 0x27533e },
  gallery: { name: "Gallery", color: 0x335274 },
  screening: { name: "Screening room", color: 0x8e2333 },
  lists: { name: "Reading and watching", color: 0x88552b },
  french: { name: "French study", color: 0x42588c },
} as const;
export type RoomId = keyof typeof ROOMS;
export const wings: RoomId[] = ["library", "screening", "gallery", "lists", "french"];
