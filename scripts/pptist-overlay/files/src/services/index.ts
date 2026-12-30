export default {
  async getMockData(filename: string): Promise<any> {
    const response = await fetch(`./mocks/${filename}.json`)
    if (!response.ok) throw new Error(`Mock data request failed: ${response.status}`)
    return response.json()
  },
}
