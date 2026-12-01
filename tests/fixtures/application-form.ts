import type { Control, PageSnapshot } from '../../src/shared/contracts';

const field = (id: string, label: string, type: string, required: boolean): Control => ({
  id,
  name: id,
  label,
  type,
  required,
  tag: 'input',
  frame: 0,
  value: '',
  options: [],
  href: '',
  maxLength: -1,
  visible: true,
  disabled: false,
});

export const applicationForm: PageSnapshot = {
  url: 'https://fixture.example/application',
  title: 'Fixture Engineer',
  text: 'Employer application fixture',
  blocked: null,
  fingerprint: 'empty',
  scrollBounds: { canDown: false, canUp: false },
  controls: [
    field('name', 'Full Name', 'text', true),
    field('pronunciation', 'Name Pronunciation', 'text', false),
    field('pronouns', 'Preferred Pronouns: He/Him', 'radio', false),
    field('email', 'Email', 'email', true),
    field('resume', 'Resume', 'file', true),
  ],
};
