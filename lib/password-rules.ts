// One password rule for sign-up, reset, account and the staff API.
export const PASSWORD_MIN = 10;

export const passwordRules = [
  { label: `${PASSWORD_MIN} أحرف على الأقل`, test: (value: string) => value.length >= PASSWORD_MIN },
  { label: 'حرف كبير وصغير', test: (value: string) => /[A-Z]/.test(value) && /[a-z]/.test(value) },
  { label: 'رقم واحد على الأقل', test: (value: string) => /\d/.test(value) },
  { label: 'رمز خاص مثل ! أو @', test: (value: string) => /[^A-Za-z\d]/.test(value) },
];
