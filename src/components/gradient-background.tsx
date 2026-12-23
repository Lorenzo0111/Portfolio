export default function GradientBackground() {
  return (
    <div
      data-snow="off"
      className="fixed inset-0 z-0 pointer-events-none"
    >
      <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-primary/10 rounded-full blur-[80px] md:blur-[120px]" />
      <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-blue-500/10 rounded-full blur-[80px] md:blur-[120px]" />
    </div>
  );
}
