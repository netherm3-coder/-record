export const firebaseConfig = {
  apiKey: "AIzaSyApcu3R3CoGMjkLYkbPcMntSg6QLqIX6uE",
  authDomain: "myworkout-b87bb.firebaseapp.com",
  projectId: "myworkout-b87bb",
  storageBucket: "myworkout-b87bb.firebasestorage.app",
  messagingSenderId: "195021109964",
  appId: "1:195021109964:web:c2c278ded480c7acfbe069",
  measurementId: "G-179ZG65WMS",
};

// UID акаунта власника (Firebase Console → Authentication → Users → User UID).
// Лише цей акаунт бачить адмінку: запис рекордів, фото, Архів, Фундамент, Стрільбу, Банки, Відвідувачів.
// Будь-який інший акаунт проєкту (наприклад, із WorkoutTitan) — лише перегляд, як гість.
// UID не секрет: дані захищають правила Firestore, а не цей рядок.
export const ADMIN_UID = "3O8onG8nttf4DKknz5U8TfuKpxX2";
