import { monthInput, periodFor } from './payrollForm'

export const payroll = '/app/payroll'
export const employee = '/employee'
export const employees = '/app/employees'
export const treasury = '/app/treasury'
export const docs = '/docs'
export const newPayroll = payroll + '/new'
export const detailPath = (period: number) => payroll + '/' + period

export function detailPeriod(path: string) {
  if (!/^\/app\/payroll\/[1-9]\d{3}(0[1-9]|1[0-2])$/.test(path)) return undefined
  return periodFor(monthInput(Number(path.slice(-6))))
}

export function employerPage(path: string) {
  return [payroll, employees, newPayroll, treasury].includes(path) || detailPeriod(path) !== undefined
}

export function pageTitle(path: string) {
  if (path === '/app/vault') return 'Monthly vault'
  if (path === '/connect') return 'Connect wallet'
  if (path === newPayroll) return 'New payroll'
  if (path === employee) return 'Employee portal'
  if (path === employees) return 'Employees'
  if (path === treasury) return 'Treasury'
  if (path === docs) return 'Documentation'
  if (path === payroll) return 'Payroll history'
  if (detailPeriod(path)) return 'Payroll details'
  return 'Payroll overview'
}
