// Time-of-day suggestions, on Indian time. Used by the web app's starter chips and Genie's prompt.
export function mealSlot(now = new Date()): { name: string; ideas: string[] } {
  const hour = Number(now.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', hour12: false }));
  if (hour >= 5 && hour < 11) return { name: 'breakfast time', ideas: ['South Indian breakfast under ₹200', 'Something light and healthy'] };
  if (hour >= 11 && hour < 16) return { name: 'lunch time', ideas: ['Biryani for lunch under ₹350', 'A light lunch in 35 minutes'] };
  if (hour >= 16 && hour < 19) return { name: 'evening snack time', ideas: ['Street food under ₹200', 'Kuch spicy snack chahiye'] };
  if (hour >= 19 && hour < 23) return { name: 'dinner time', ideas: ['North Indian dinner for two', 'Something spicy under ₹300'] };
  return { name: 'late night', ideas: ['A dessert under ₹200', 'Something quick, under 35 minutes'] };
}
