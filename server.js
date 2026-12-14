require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());
app.use(express.static('public'));

// เชื่อมต่อ Supabase (ใช้ Service Role Key เพื่อจัดการ Storage และฐานข้อมูลได้เต็มสิทธิ์)
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
);

// ตั้งค่า Multer รับไฟล์รูปภาพในหน่วยความจำ (สูงสุด 5MB)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 }
});

// ฟังก์ชันส่งข้อความแจ้งเตือนเข้ากลุ่ม LINE
async function sendLineNotify(messageText, imageUrl = null) {
  const messages = [{ type: 'text', text: messageText }];
  if (imageUrl) {
    messages.push({
      type: 'image',
      originalContentUrl: imageUrl,
      previewImageUrl: imageUrl
    });
  }

  await axios.post(
    'https://api.line.me/v2/bot/message/push',
    {
      to: process.env.LINE_GROUP_ID,
      messages: messages
    },
    {
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.LINE_TOKEN}`
      }
    }
  );
}

// API 1: ทดสอบสถานะเซิร์ฟเวอร์และยิงทดสอบ LINE
app.get('/api/test-line', async (req, res) => {
  try {
    await sendLineNotify('🔔 ทดสอบการเชื่อมต่อระบบแจ้งซ่อม (Defect Alert) สำเร็จ!');
    res.json({ success: true, message: 'ส่งข้อความทดสอบเข้ากลุ่ม LINE เรียบร้อยแล้ว' });
  } catch (error) {
    console.error('LINE Error:', error.response?.data || error.message);
    res.status(500).json({ success: false, error: error.response?.data || error.message });
  }
});

// API 2: ดึงรายการแจ้งซ่อมทั้งหมด
app.get('/api/repairs', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('repair_requests')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) throw error;
    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

// API 3: บันทึกแจ้งซ่อมใหม่ + อัปโหลดรูป + แจ้งเตือน LINE
app.post('/api/repairs', upload.single('image'), async (req, res) => {
  try {
    const { title, description, location, reporter_name, reporter_role } = req.body;
    let imageUrl = null;

    // 1. อัปโหลดรูปภาพไปยัง Supabase Storage (ถ้ามี)
    if (req.file) {
      const fileExt = req.file.originalname.split('.').pop();
      const fileName = `${Date.now()}-${Math.round(Math.random() * 1e9)}.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from('defect-images')
        .upload(fileName, req.file.buffer, {
          contentType: req.file.mimetype
        });

      if (uploadError) throw uploadError;

      const { data: publicUrlData } = supabase.storage
        .from('defect-images')
        .getPublicUrl(fileName);

      imageUrl = publicUrlData.publicUrl;
    }

    // 2. บันทึกข้อมูลลงตาราง repair_requests
    const { data, error } = await supabase
      .from('repair_requests')
      .insert([
        {
          title,
          description,
          location,
          reporter_name,
          reporter_role,
          image_url: imageUrl,
          status: 'pending'
        }
      ])
      .select()
      .single();

    if (error) throw error;

    // 3. ส่งแจ้งเตือนเข้ากลุ่ม LINE
    const lineMessage =
      `🛠️ มีรายการแจ้งซ่อมใหม่!\n` +
      `📌 หัวข้อ: ${title}\n` +
      `📍 สถานที่: ${location}\n` +
      `📝 รายละเอียด: ${description || '-'}\n` +
      `👤 ผู้แจ้ง: ${reporter_name} (${reporter_role || 'ไม่ระบุ'})`;

    await sendLineNotify(lineMessage, imageUrl);

    res.json({ success: true, data });
  } catch (error) {
    console.error('Submit Repair Error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// API 4: อัปเดตสถานะงานซ่อม
app.patch('/api/repairs/:id/status', async (req, res) => {
  try {
    const { id } = req.params;
    const { status } = req.body;

    const { data, error } = await supabase
      .from('repair_requests')
      .update({ status })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;

    const statusText =
      status === 'in_progress' ? 'กำลังดำเนินการซ่อม 🔧' :
      status === 'completed' ? 'ซ่อมเสร็จสิ้นแล้ว ✅' : 'รอดำเนินการ ⏳';

    await sendLineNotify(
      `📢 อัปเดตสถานะงานซ่อม\n` +
      `📌 หัวข้อ: ${data.title}\n` +
      `📍 สถานที่: ${data.location}\n` +
      `📊 สถานะใหม่: ${statusText}`
    );

    res.json({ success: true, data });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});